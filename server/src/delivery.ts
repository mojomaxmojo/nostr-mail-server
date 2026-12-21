import { lookup } from 'node:dns/promises'
import nodemailer, { type NodemailerError } from 'nodemailer'
import { UndeliverableDomain } from './dns.js'
import type { SmtpRelay } from './types.js'

const CONNECTION_TIMEOUT_MS = 30_000

export interface DeliveryResult {
  // Deferred means the recipient's server may take it later.
  status: 'delivered' | 'deferred' | 'failed'
  response: string
}

export interface MailTransport {
  // Sends one message to recipients of the same domain, with a result for each.
  deliver(domain: string, mailFrom: string, recipients: string[], message: Buffer): Promise<Map<string, DeliveryResult>>
}

interface TransportOptions {
  // The EHLO name, which the address of this server should resolve back to.
  heloName: string
  findExchangers: (domain: string) => Promise<string[]>
  // The IPv4 addresses of an MX host. The container has no IPv6, and when a
  // host publishes an AAAA record Node connects to that first and fails with
  // ENETUNREACH, so the MX host names are resolved to their IPv4 addresses and
  // connected to by address, with the host name kept for the TLS servername.
  findAddresses?: (host: string) => Promise<string[]>
  // Hands every message to this relay instead of the MX hosts, as a host whose
  // network blocks outbound port 25 needs. Null delivers straight to the MX.
  relay?: SmtpRelay | null
  port?: number
}

// Delivers straight to the recipient domain's MX hosts, trying the next one
// while a host cannot be reached or answers with a temporary error, or through
// the configured submission relay when there is one.
export function createSmtpTransport({
  heloName,
  findExchangers,
  findAddresses = defaultFindAddresses,
  relay = null,
  port = 25,
}: TransportOptions): MailTransport {
  async function send(address: string, host: string, mailFrom: string, recipients: string[], message: Buffer) {
    const transport = nodemailer.createTransport({
      host: address,
      port,
      name: heloName,
      // Opportunistic TLS, as between mail servers: their certificates are rarely checkable.
      opportunisticTLS: true,
      tls: { rejectUnauthorized: false, servername: host },
      connectionTimeout: CONNECTION_TIMEOUT_MS,
    })
    try {
      return await transport.sendMail({ envelope: { from: mailFrom, to: recipients }, raw: message })
    } finally {
      transport.close()
    }
  }

  async function sendRelay(current: SmtpRelay, mailFrom: string, recipients: string[], message: Buffer) {
    const transport = nodemailer.createTransport({
      host: current.host,
      port: current.port,
      // 465 and 2465 speak TLS from the first byte; 587, 2525 and 2587 upgrade with STARTTLS.
      secure: current.tls === 'implicit',
      requireTLS: current.tls === 'starttls',
      name: heloName,
      // The relay presents a certificate for its own name: verify it.
      tls: { rejectUnauthorized: true },
      ...(current.auth ? { auth: current.auth } : {}),
      connectionTimeout: CONNECTION_TIMEOUT_MS,
      greetingTimeout: CONNECTION_TIMEOUT_MS,
      socketTimeout: CONNECTION_TIMEOUT_MS * 2,
    })
    try {
      return await transport.sendMail({ envelope: { from: mailFrom, to: recipients }, raw: message })
    } finally {
      transport.close()
    }
  }

  return {
    async deliver(domain, mailFrom, recipients, message) {
      if (relay) {
        try {
          const info = await sendRelay(relay, mailFrom, recipients, message)
          return resultsFor(recipients, info.rejectedErrors ?? [], delivered(info.response))
        } catch (error) {
          const { rejectedErrors } = error as NodemailerError
          if (rejectedErrors) return resultsFor(recipients, rejectedErrors, failed('Refused'))
          return sameFor(recipients, resultOf(error as NodemailerError))
        }
      }

      let hosts: string[]
      try {
        hosts = await findExchangers(domain)
      } catch (error) {
        if (error instanceof UndeliverableDomain) return sameFor(recipients, failed(error.message))
        return sameFor(recipients, deferred(`The MX lookup of ${domain} failed: ${(error as Error).message}`))
      }

      let last = deferred(`No mail server of ${domain} could be reached`)
      for (const host of hosts) {
        let addresses: string[]
        try {
          addresses = await findAddresses(host)
        } catch (error) {
          last = deferred(`The address lookup of ${host} failed: ${(error as Error).message}`)
          continue
        }
        if (!addresses.length) {
          last = deferred(`No IPv4 address for ${host}`)
          continue
        }

        for (const address of addresses) {
          try {
            const info = await send(address, host, mailFrom, recipients, message)
            return resultsFor(recipients, info.rejectedErrors ?? [], delivered(info.response))
          } catch (error) {
            const { rejectedErrors } = error as NodemailerError
            if (rejectedErrors) return resultsFor(recipients, rejectedErrors, failed('Refused'))

            last = resultOf(error as NodemailerError)
            if (last.status === 'failed') break
          }
        }
        if (last.status === 'failed') break
      }
      return sameFor(recipients, last)
    },
  }
}

// The system resolver, IPv4 only; an address literal passes through.
async function defaultFindAddresses(host: string): Promise<string[]> {
  const entries = await lookup(host, { family: 4, all: true })
  return entries.map((entry) => entry.address)
}

function resultsFor(
  recipients: string[],
  rejected: NodemailerError[],
  otherwise: DeliveryResult,
): Map<string, DeliveryResult> {
  const results = sameFor(recipients, otherwise)
  for (const error of rejected) {
    const recipient = recipients.find((address) => address.toLowerCase() === error.recipient?.toLowerCase())
    if (recipient) results.set(recipient, resultOf(error))
  }
  return results
}

function sameFor(recipients: string[], result: DeliveryResult): Map<string, DeliveryResult> {
  return new Map(recipients.map((recipient) => [recipient, result]))
}

// Only a 5xx reply is permanent: a connection that failed may work next time.
function resultOf(error: NodemailerError): DeliveryResult {
  const response = error.response ?? error.message
  return error.responseCode && error.responseCode >= 500 ? failed(response) : deferred(response)
}

const delivered = (response: string): DeliveryResult => ({ status: 'delivered', response })
const deferred = (response: string): DeliveryResult => ({ status: 'deferred', response })
const failed = (response: string): DeliveryResult => ({ status: 'failed', response })
