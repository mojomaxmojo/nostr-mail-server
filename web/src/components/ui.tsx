import {
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { LOCALES, type Locale, MESSAGES, useMessages } from '../i18n'

export const TONES = { ok: 'text-ok', wait: 'text-wait', bad: 'text-bad', none: 'text-muted' }

export type Tone = keyof typeof TONES

// On touch screens, the controls are 44 px tall at least.
const VARIANTS = {
  primary: 'rounded-md bg-ink px-4 py-2 font-medium text-paper hover:bg-ink/85 pointer-coarse:py-3',
  secondary: 'rounded-md border border-rule px-4 py-2 font-medium hover:border-muted pointer-coarse:py-3',
  quiet:
    'text-muted underline decoration-rule underline-offset-4 hover:text-ink hover:decoration-muted pointer-coarse:py-3',
}

// The small buttons beside the text of a row. Each one adds its hover color.
export const ROW_BUTTON =
  'shrink-0 cursor-pointer rounded px-1.5 py-0.5 font-sans text-muted text-sm hover:bg-rule/60 disabled:cursor-default disabled:opacity-50 pointer-coarse:py-3'

export const FIELD = 'rounded-md border border-field bg-surface px-3 py-2 text-sm pointer-coarse:py-3'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof VARIANTS }

export function Button({ variant = 'primary', className = '', type = 'button', ...props }: ButtonProps) {
  return (
    <button
      type={type}
      className={`cursor-pointer transition-colors disabled:cursor-default disabled:opacity-50 ${VARIANTS[variant]} ${className}`}
      {...props}
    />
  )
}

type ButtonLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { variant?: keyof typeof VARIANTS }

export function ButtonLink({ variant = 'primary', className = '', ...props }: ButtonLinkProps) {
  return <a className={`inline-block transition-colors ${VARIANTS[variant]} ${className}`} {...props} />
}

export function BackLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} className="inline-block text-muted text-sm hover:text-ink pointer-coarse:py-3">
      <span aria-hidden="true">← </span>
      {children}
    </a>
  )
}

// What a button of a row acts on, read after its visible label so that voice control finds it by that label.
export function Target({ children }: { children: string }) {
  return <span className="sr-only"> {children}</span>
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const t = useMessages().copy
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const shown = state === 'copied' ? t.done : state === 'failed' ? t.failed : t.action

  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 1500)
    return () => clearTimeout(timer)
  }, [state])

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setState('copied')
    } catch {
      setState('failed')
    }
  }

  return (
    <>
      <button type="button" onClick={copy} aria-label={t.label(label)} className={`${ROW_BUTTON} hover:text-ink`}>
        {shown}
      </button>
      {/* The name of the button does not change, so the outcome is told apart. */}
      <span role="status" className="sr-only">
        {state === 'idle' ? '' : shown}
      </span>
    </>
  )
}

// Asks before a destructive action. The question takes the focus, so that a screen reader reads it.
export function Confirmation({
  question,
  action,
  acting,
  busy,
  onConfirm,
  onCancel,
}: {
  question: string
  action: string
  acting: string
  busy: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const t = useMessages().common
  const asked = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => asked.current?.focus(), [])

  return (
    <>
      <span ref={asked} tabIndex={-1}>
        {question}
      </span>
      <Button variant="quiet" className="text-bad" onClick={onConfirm} disabled={busy}>
        {busy ? acting : action}
      </Button>
      <Button variant="quiet" onClick={onCancel} disabled={busy}>
        {t.cancel}
      </Button>
    </>
  )
}

// Each language named in its own, for a reader who does not understand the current one. A <details> opens without
// script, on the pages rendered at build time.
export function LanguageMenu({ current, href }: { current: Locale; href: (locale: Locale) => string }) {
  const menu = useRef<HTMLDetailsElement>(null)

  useEffect(() => {
    function closeOutside(event: Event) {
      if (menu.current?.open && !menu.current.contains(event.target as Node)) menu.current.open = false
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !menu.current?.open) return
      menu.current.open = false
      menu.current.querySelector('summary')?.focus()
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('focusin', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('focusin', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [])

  return (
    <details ref={menu} className="relative">
      <summary
        aria-label={MESSAGES[current].languageMenu(MESSAGES[current].language)}
        className="flex cursor-pointer list-none items-center gap-1.5 text-muted hover:text-ink pointer-coarse:py-3 [&::-webkit-details-marker]:hidden"
      >
        {MESSAGES[current].language}
        <span aria-hidden="true">▾</span>
      </summary>
      <ul className="absolute top-full right-0 z-10 mt-2 w-52 rounded-md border border-rule bg-surface p-2 shadow-lg">
        {LOCALES.map((locale) => (
          <li key={locale}>
            <a
              href={href(locale)}
              lang={locale}
              hrefLang={locale}
              aria-current={locale === current ? 'true' : undefined}
              className={`block rounded px-2 py-1.5 hover:bg-rule/60 pointer-coarse:py-3 ${locale === current ? 'font-medium text-ink' : 'text-muted hover:text-ink'}`}
            >
              {MESSAGES[locale].language}
            </a>
          </li>
        ))}
      </ul>
    </details>
  )
}

export function ErrorText({ id, children }: { id?: string; children: string | null }) {
  if (!children) return null
  return (
    <p id={id} role="alert" className="text-bad text-sm">
      {children}
    </p>
  )
}

// Ties a field to the error its form shows.
export function fieldError(error: string | null, errorId: string) {
  return { 'aria-invalid': error !== null, 'aria-describedby': error ? errorId : undefined }
}
