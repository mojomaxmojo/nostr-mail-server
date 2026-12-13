import { randomBytes } from 'node:crypto'
import { npubEncode } from 'nostr-tools/nip19'
import { findMailbox, POSTMASTER_LOCAL_PART, parseEmailAddress } from './address.js'
import { sendServerEmail } from './inbound.js'
import type { Language } from './language.js'
import { base64Lines, encodeWords, rfc5322Date } from './mime.js'
import type { PushNotifier } from './push.js'
import type { RelayNetwork } from './relays.js'
import type { SettingsStore } from './settings.js'
import type { DomainRepository, MembershipRequest } from './types.js'

type NewMember = Pick<MembershipRequest, 'pubkey' | 'triedFrom'>

type NewRequest = Pick<MembershipRequest, 'pubkey' | 'triedFrom' | 'message'>

interface NoticeLogger {
  info(details: object, message: string): void
  error(details: object, message: string): void
}

// Tells the admins, and the keys they set to be told too, that a key asks to become a member. Sent once: an email that
// no relay takes is lost, and the request still waits on the admin page.
export async function announceRequest(
  repo: DomainRepository,
  relays: RelayNetwork,
  {
    admins,
    settings,
    mxHost,
    notify,
  }: { admins: string[]; settings: SettingsStore; mxHost: string; notify: PushNotifier },
  request: NewRequest,
  log: NoticeLogger,
): Promise<void> {
  try {
    const found = await findSendingAddress(repo, request)
    const domain = found ? await repo.findDomain(found.domain) : (await repo.listDomains())[0]
    if (!domain) return

    const address = found && `${found.localPart}@${found.domain}`
    const told = [...new Set([...admins, ...settings.current.requestWatchers])]
    const reached = await Promise.all(
      told.map(async (pubkey) => {
        try {
          const write = (language: Language) => requestEmail(language, domain.domain, request, address, mxHost)
          return (await sendServerEmail(relays, domain, pubkey, write, notify)).length > 0
        } catch (error) {
          log.error({ error }, 'The email about a membership request could not be sent')
          return false
        }
      }),
    )
    log.info(
      { domain: domain.domain, keys: told.length, reached: reached.filter(Boolean).length },
      'Sent the emails about a membership request',
    )
  } catch (error) {
    log.error({ error }, 'The emails about a membership request could not be written')
  }
}

// An answer goes to the key that asks.
function requestEmail(
  language: Language,
  domain: string,
  { pubkey, message }: NewRequest,
  address: string | null,
  mxHost: string,
): Buffer {
  const npub = npubEncode(pubkey)
  // In deploy/, the site answers on the MX host.
  const adminPage = `https://${mxHost}/admin#requests`
  const lines = message === null ? null : message.split(/\r?\n/)
  return noticeEmail(domain, {
    language,
    to: `${POSTMASTER_LOCAL_PART}@${domain}`,
    replyTo: address ?? undefined,
    ...REQUEST_EMAIL[language]({ npub, address, adminPage, message: lines }),
  })
}

interface RequestFacts {
  npub: string
  address: string | null
  adminPage: string
  message: string[] | null
}

// The key's message comes last, so that nothing it writes passes for the server's words.
const REQUEST_EMAIL: Record<Language, (facts: RequestFacts) => Pick<Notice, 'subject' | 'text'>> = {
  en: ({ npub, address, adminPage, message }) => ({
    subject: `Membership request from ${address ?? npub}`,
    text: [
      'This key asks to become a member of this server:',
      npub,
      '',
      'An admin accepts or refuses it here:',
      adminPage,
      '',
      ...(address ? [`To write to it, answer this email: it goes to ${address}.`, ''] : []),
      ...(message === null ? ['It tried to send an email, and wrote no message.'] : ['Its message:', '', ...message]),
    ],
  }),
  fr: ({ npub, address, adminPage, message }) => ({
    subject: `${address ?? npub} demande à devenir membre`,
    text: [
      'Cette clé demande à devenir membre de ce serveur :',
      npub,
      '',
      "Un admin l'accepte ou la refuse ici :",
      adminPage,
      '',
      ...(address ? [`Pour lui écrire, répondez à cet e-mail : il part à ${address}.`, ''] : []),
      ...(message === null
        ? ["Elle a essayé d'envoyer un e-mail, sans écrire de message."]
        : ['Son message :', '', ...message]),
    ],
  }),
}

// Tells a key that asked to become a member that it is one. Sent once: an email that no relay takes is lost.
export async function welcomeMember(
  repo: DomainRepository,
  relays: RelayNetwork,
  notify: PushNotifier,
  member: NewMember,
  log: NoticeLogger,
): Promise<void> {
  try {
    const address = await findSendingAddress(repo, member)
    const domain = address && (await repo.findDomain(address.domain))
    if (!domain) return

    const to = `${address.localPart}@${address.domain}`
    const write = (language: Language) => noticeEmail(domain.domain, { language, to, ...WELCOME_EMAIL[language](to) })
    const accepted = await sendServerEmail(relays, domain, member.pubkey, write, notify)
    log.info(
      { domain: domain.domain, relays: accepted.length },
      accepted.length ? 'Told a key it is a member' : 'No relay took the email to a new member',
    )
  } catch (error) {
    log.error({ error }, 'The email to a new member could not be sent')
  }
}

const WELCOME_EMAIL: Record<Language, (address: string) => Pick<Notice, 'subject' | 'text'>> = {
  en: (address) => ({
    subject: 'You can now send email',
    text: [
      'You are now a member of this server.',
      '',
      'You can send email from this address, and from the others you create here:',
      address,
      '',
      'If an email was refused before, send it again.',
    ],
  }),
  fr: (address) => ({
    subject: 'Vous pouvez maintenant envoyer des e-mails',
    text: [
      'Vous êtes maintenant membre de ce serveur.',
      '',
      'Vous pouvez envoyer des e-mails depuis cette adresse, et depuis les autres que vous créez ici :',
      address,
      '',
      'Si un e-mail a été refusé avant, envoyez-le à nouveau.',
    ],
  }),
}

// The address the key tried to send from while it is still its own, else one it created, else its npub address.
async function findSendingAddress(
  repo: DomainRepository,
  { pubkey, triedFrom }: NewMember,
): Promise<{ localPart: string; domain: string } | null> {
  const tried = triedFrom ? parseEmailAddress(triedFrom) : null
  const triedDomain = tried && (await repo.findDomain(tried.domain))
  if (triedDomain && (await findMailbox(repo, triedDomain, tried.localPart))?.pubkeys.includes(pubkey)) return tried

  const created = (await repo.listKeyAddresses(pubkey)).find((address) => address.createdBy === pubkey)
  if (created) return created

  const [domain] = await repo.listSharedDomains()
  return domain ? { localPart: npubEncode(pubkey), domain } : null
}

interface Notice {
  language: Language
  to: string
  replyTo?: string
  subject: string
  text: string[]
}

// From postmaster@, so that an answer reaches the admins unless it goes to `replyTo`. In base64, since what a key wrote
// can hold any character and lines of any length.
function noticeEmail(domain: string, { language, to, replyTo, subject, text }: Notice): Buffer {
  const lines = [
    `From: ${domain} <${POSTMASTER_LOCAL_PART}@${domain}>`,
    `To: <${to}>`,
    ...(replyTo ? [`Reply-To: <${replyTo}>`] : []),
    `Subject: ${encodeWords(subject)}`,
    `Date: ${rfc5322Date(new Date())}`,
    `Message-ID: <${randomBytes(16).toString('hex')}@${domain}>`,
    'Auto-Submitted: auto-generated',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    `Content-Language: ${language}`,
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(Buffer.from([...text, ''].join('\r\n'))),
    '',
  ]
  return Buffer.from(lines.join('\r\n'))
}
