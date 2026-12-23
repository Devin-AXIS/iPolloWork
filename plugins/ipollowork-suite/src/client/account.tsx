/** Account state has one owner shared by the native settings page and launcher. */
import { useEffect, useState, type FormEvent } from 'react'
import type { AccountSnapshot } from './account-controller.ts'
import type { Labels } from './locale.ts'
import type { LauncherProps } from './native.ts'
import { IconEyeOffOutlineRegular, IconEyeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { FormButton, SegmentedControl, TextInput } from '../../../_shared/ui/controls.tsx'
import { AccountArt, ArrowGlyph, LockGlyph, MailGlyph, Monogram } from './glyphs.tsx'
import { MembershipPanel } from './membership.tsx'
import css from './suite.module.css'

interface AccountProps {
  useLabels<T>(selector: (value: Labels) => T): T; useAccount<T>(selector: (value: AccountSnapshot) => T): T;
  signIn(email: string, password: string): Promise<void>; signUp(name: string, email: string, password: string): Promise<void>; signOut(): Promise<void>; refresh(): Promise<void>;
  registration?(): Promise<boolean>;
}
export function AccountPanel({ useLabels, useAccount, signIn, signUp, signOut, refresh, registration }: AccountProps) {
  const t = useLabels(value => value); const { account, busy, error } = useAccount(value => value)
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('')
  const [registering, setRegistering] = useState(false); const [reveal, setReveal] = useState(false)
  useEffect(() => { void refresh() }, [refresh])
  // The service can close self sign-up; it rejects registration either way, so the switch is only hidden.
  const [signUpOpen, setSignUpOpen] = useState(true)
  const anonymous = account?.status === 'anonymous'
  useEffect(() => {
    if (!anonymous || !registration) return
    let active = true
    void registration().then(open => { if (active) setSignUpOpen(open) })
    return () => { active = false }
  }, [anonymous, registration])
  useEffect(() => { if (account?.status === 'signed-in' || !signUpOpen) setRegistering(false) }, [account?.status, signUpOpen])
  const submit = (event: FormEvent) => {
    event.preventDefault(); const secret = password; setPassword('')
    // The account service requires a display name; the email's local part is the editable default.
    if (registering) void signUp(email.split('@')[0] || email, email, secret)
    else void signIn(email, secret)
  }
  const message = error && (error === 'IPW_EMAIL_IN_USE' ? t.emailInUse
    : error === 'IPW_REGISTRATION_REJECTED' ? t.registrationError
    : error === 'IPW_SIGN_UP_DISABLED' ? t.signUpClosed
    : error === 'IPW_SIGN_IN_REQUIRED' || error === 'IPW_INVALID_LOGIN' ? t.loginError
    : error === 'IPW_LOGIN_CANCELLED' ? t.canceled : t.error)
  const service = <p className={css.authService}>
    <span aria-hidden="true" data-state={error === 'IPW_SERVICE_UNAVAILABLE' ? 'down' : 'up'}/>
    {t.service}
  </p>
  if (account?.status === 'signed-in') {
    return <section className={`${css.authPage} ${css.memberPage}`}>
      <MembershipPanel key={account.user.id} account={account} t={t} refreshAccount={refresh} signOut={signOut} service={service}/>
    </section>
  }
  return <section className={css.authPage}>
    <div className={css.glassCard}>
      <div className={css.authColumn}>
        <AccountArt/>
        <h1>{registering ? t.createTitle : t.welcomeTitle}</h1>
        <p className={css.authLead}>{t.accountIntro}</p>
        {signUpOpen ? <SegmentedControl className={css.authSwitch!} label={t.account} value={registering ? 'register' : 'sign-in'}
          options={[{ id: 'sign-in', label: t.signIn }, { id: 'register', label: t.registerAccount }]}
          disabled={busy} change={mode => { setRegistering(mode === 'register'); setPassword('') }}/>
          : <p className={css.authLead}>{t.signUpClosed}</p>}
        <form className={css.authForm} onSubmit={submit}>
          <TextInput icon={<MailGlyph size={15}/>} aria-label={t.email} type="email" placeholder={t.email}
            value={email} onChange={event => setEmail(event.target.value)} autoComplete="username" required disabled={busy}/>
          <div className={css.passwordField}>
            <TextInput icon={<LockGlyph size={15}/>} aria-label={t.password} type={reveal ? 'text' : 'password'}
              placeholder={registering ? t.passwordHint : t.password} value={password} onChange={event => setPassword(event.target.value)}
              autoComplete={registering ? 'new-password' : 'current-password'} minLength={registering ? 10 : undefined}
              maxLength={1024} required disabled={busy}/>
            <FormButton type="button" className={css.fieldAction} aria-label={reveal ? t.hidePassword : t.showPassword}
              aria-pressed={reveal} onClick={() => setReveal(value => !value)}>
              {reveal ? <IconEyeOffOutlineRegular size={15}/> : <IconEyeOutlineRegular size={15}/>}
            </FormButton>
          </div>
          {message && <p role="alert" className={css.authError}>{message}</p>}
          <FormButton variant="primary" className={css.authSubmit} type="submit" disabled={busy || !email || !password}>{busy ? t.loading : registering ? t.registerAndSignIn : t.signIn}<ArrowGlyph size={14}/></FormButton>
        </form>
        {service}
      </div>
    </div>
  </section>
}
export function AccountLauncher({ wide, openSettings, useAccount, useLabels, bindSettings }: LauncherProps & Pick<AccountProps, 'useAccount' | 'useLabels'> & { bindSettings(open: (section?: string) => void): () => void }) {
  const t = useLabels(value => value); const { account } = useAccount(value => value)
  useEffect(() => bindSettings(openSettings), [bindSettings, openSettings])
  return <button className={css.launcher} onClick={() => openSettings('ipollowork-account')} title={t.account} aria-label={t.account}>
    {account?.status === 'signed-in' ? <Monogram id={account.user.email} label={account.user.name || account.user.email} size={26} round/> : <span className={css.avatar} aria-hidden="true">iP</span>}
    {wide && <span>{account?.status === 'signed-in' ? account.user.name || account.user.email : t.account}</span>}
  </button>
}
