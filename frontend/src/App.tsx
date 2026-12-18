import { useEffect, useMemo, useState } from 'react'
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { ArrowDownRight, ArrowLeft, ArrowRight, Check, ChevronDown, Clapperboard, Copy, Eye, EyeOff, Film, Heart, Link2, LockKeyhole, LogOut, Mail, MessageCircle, Play, Plus, Radio, Settings, Sparkles, Ticket, Users, X } from 'lucide-react'
import { api, clearToken, getToken, saveRoomToken, setToken, type AuthResult, type CreatedRoom } from './api'
import type { Room, User } from './types'
import { RoomScreen } from './RoomScreen'

function useSession() {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    if (!getToken()) { setLoading(false); return }
    api<User>('/api/auth/me').then(setUser).catch(() => { clearToken(); setUser(null) }).finally(() => setLoading(false))
  }, [])
  useEffect(() => {
    const expireSession = () => setUser(null)
    window.addEventListener('togetherflix:unauthorized', expireSession)
    return () => window.removeEventListener('togetherflix:unauthorized', expireSession)
  }, [])
  return { user, setUser, loading }
}

function App() {
  const session = useSession()
  const navigate = useNavigate()
  const [toast, setToast] = useState('')
  const notify = (message: string) => { setToast(message); window.setTimeout(() => setToast(''), 3200) }
  if (session.loading) return <main className="center-page"><div className="spinner" /><p className="muted">Getting your movie night ready…</p></main>
  return <>
    <Routes>
      <Route path="/" element={<LandingPage user={session.user} onStart={() => navigate(session.user ? '/dashboard' : '/auth')} />} />
      <Route path="/auth" element={session.user ? <Navigate to="/dashboard" replace /> : <AuthPage onSuccess={(user) => { session.setUser(user); const invite = sessionStorage.getItem('togetherflix.pendingInvite'); sessionStorage.removeItem('togetherflix.pendingInvite'); navigate(invite ? `/room/${invite}` : '/dashboard') }} />} />
      <Route path="/dashboard" element={session.user ? <Dashboard user={session.user} onLogout={() => { clearToken(); session.setUser(null); navigate('/') }} notify={notify} /> : <Navigate to="/auth" replace />} />
      <Route path="/settings" element={session.user ? <SettingsPage user={session.user} onUserUpdate={session.setUser} onLogout={() => { clearToken(); session.setUser(null); navigate('/') }} /> : <Navigate to="/auth" replace />} />
      <Route path="/room/:token" element={session.user ? <InviteRoute user={session.user} notify={notify} /> : <InviteAuthRedirect />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    <AnimatePresence>{toast && <motion.div className="toast" initial={{ y: 18, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 10, opacity: 0 }}><Check size={16} />{toast}</motion.div>}</AnimatePresence>
  </>
}

function InviteAuthRedirect() {
  const { token = '' } = useParams()
  const location = useLocation()
  useEffect(() => { sessionStorage.setItem('togetherflix.pendingInvite', token) }, [token])
  return <Navigate to="/auth" replace state={{ from: location.pathname }} />
}

function InviteRoute({ user, notify }: { user: User; notify: (value: string) => void }) {
  const { token = '' } = useParams()
  const [room, setRoom] = useState<Room | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    api<Room>('/api/rooms/join', { method: 'POST', body: JSON.stringify({ invitation_token: token }) }).then((joined) => {
      setRoom(joined); saveRoomToken(joined.id, token)
    }).catch((reason: Error) => setError(reason.message))
  }, [token])
  if (error) return <main className="center-page"><div className="error-card"><div className="icon-orb danger"><X /></div><h1>Couldn’t join this room</h1><p>{error}</p><Link className="button primary" to="/dashboard">Go to dashboard</Link></div></main>
  if (!room) return <main className="center-page"><div className="spinner" /><p className="muted">Joining your movie night…</p></main>
  return <RoomScreen roomId={room.id} initialRoom={room} user={user} notify={notify} onExit={() => window.location.assign('/dashboard')} />
}

function LandingPage({ user, onStart }: { user: User | null; onStart: () => void }) {
  return <main className="landing">
    <div className="landing-glow glow-one" /><div className="landing-glow glow-two" />
    <header className="top-nav page-wrap">
      <Link to="/" className="brand"><span className="brand-icon"><Clapperboard size={20} /></span><span>Together<span className="brand-accent">Flix</span></span></Link>
      <div className="nav-right"><span className="nav-note"><span className="live-dot" /> Private by design</span><button className="button ghost small" onClick={onStart}>{user ? 'Your rooms' : 'Sign in'}<ArrowRight size={15} /></button></div>
    </header>
    <section className="hero page-wrap">
      <motion.div className="hero-copy" initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .7 }}>
        <div className="eyebrow"><Sparkles size={13} /> YOUR OWN LITTLE CINEMA</div>
        <h1>Movie night,<br /><span>together.</span></h1>
        <p className="hero-text">Press play at the same time. See their reactions. Keep the conversation going. A private cinema for two, wherever you are.</p>
        <div className="hero-actions"><button className="button primary large" onClick={onStart}><Play size={16} fill="currentColor" /> Start a movie night <ArrowRight size={16} /></button><div className="secure-note"><LockKeyhole size={13} /><span>Only invited guests can join</span></div></div>
        <div className="hero-trust"><span className="avatar-stack"><i>J</i><i>A</i><i>M</i></span><span>Good nights are better shared</span></div>
      </motion.div>
      <motion.div className="cinema-art" initial={{ opacity: 0, scale: .96, y: 14 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={{ duration: .8, delay: .18 }}>
        <div className="art-backdrop"><div className="art-horizon" /><div className="art-moon" /><div className="art-hill hill-a" /><div className="art-hill hill-b" /><div className="art-stars">✦　·　　 ✧　　 ·　✦<br />　·　✦　　·　　　·</div></div>
        <div className="art-overlay"><span className="art-label">NOW WATCHING TOGETHER</span><b>Somewhere<br />in the cosmos</b><div className="art-progress"><i /></div><div className="art-meta"><span>01:24:08</span><span>2 people watching <span className="live-dot" /></span></div></div>
        <div className="reaction-card"><span className="reaction-face">☺</span><div><b>Alex</b><span>is watching with you</span></div><Heart size={15} fill="#f487b8" color="#f487b8" /></div>
        <div className="art-orbit orbit-a" /><div className="art-orbit orbit-b" />
      </motion.div>
    </section>
    <section className="feature-row page-wrap"><Feature icon={<Radio />} title="Always in sync" body="Play, pause or skip. You’ll land on the same moment." /><Feature icon={<Users />} title="Right there with you" body="See each other’s reactions in floating video bubbles." /><Feature icon={<MessageCircle />} title="Whisper or cheer" body="A private chat for every gasp, joke and plot theory." /></section>
    <footer className="landing-footer page-wrap"><span>© 2026 TogetherFlix</span><span><LockKeyhole size={12} /> Made for your movie nights</span></footer>
  </main>
}

function Feature({ icon, title, body }: { icon: React.ReactNode; title: string; body: string }) { return <div className="feature"><span className="feature-icon">{icon}</span><div><b>{title}</b><p>{body}</p></div></div> }

function AuthPage({ onSuccess }: { onSuccess: (user: User) => void }) {
  const [register, setRegister] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('')
    try {
      const result = await api<AuthResult>(register ? '/api/auth/register' : '/api/auth/login', { method: 'POST', body: JSON.stringify(register ? { email, password, display_name: name } : { email, password }) })
      setToken(result.access_token); onSuccess(result.user)
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not sign in. Please try again.') } finally { setBusy(false) }
  }
  return <main className="auth-page"><div className="auth-side-art"><div className="auth-art-shape" /><Link className="brand" to="/"><span className="brand-icon"><Clapperboard size={20} /></span><span>Together<span className="brand-accent">Flix</span></span></Link><div className="auth-quote"><span className="quote-mark">“</span><h2>Distance means<br />so little when<br />someone means<br />so much.</h2><span className="quote-caption">YOUR MOVIE NIGHT STARTS HERE</span></div><div className="auth-side-foot">A little closer, one movie at a time.</div></div>
    <div className="auth-main"><Link to="/" className="auth-back"><ArrowLeft size={15} /> Back home</Link><motion.div className="auth-card" key={register ? 'register' : 'login'} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
      <div className="eyebrow">{register ? 'MAKE YOURSELF AT HOME' : 'WELCOME BACK'}</div><h1>{register ? 'Create your account' : 'Good to see you'}</h1><p className="auth-sub">{register ? 'Let’s make your next movie night one to remember.' : 'Your next movie night is just around the corner.'}</p>
      <form onSubmit={submit} className="auth-form">
        {register && <label>Your name<div className="input-wrap"><Users size={16} /><input required maxLength={48} autoComplete="name" placeholder="What should we call you?" value={name} onChange={e => setName(e.target.value)} /></div></label>}
        <label>Email address<div className="input-wrap"><Mail size={16} /><input required type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={e => setEmail(e.target.value)} /></div></label>
        <label>Password<div className="input-wrap"><LockKeyhole size={16} /><input required type={showPassword ? 'text' : 'password'} minLength={register ? 10 : 1} autoComplete={register ? 'new-password' : 'current-password'} placeholder={register ? 'At least 10 characters' : 'Your password'} value={password} onChange={e => setPassword(e.target.value)} /><button type="button" className="input-action" aria-label="Show password" onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={16} /> : <Eye size={16} />}</button></div></label>
        {error && <div className="form-error">{error}</div>}
        <button className="button primary full" disabled={busy}>{busy ? 'One moment…' : register ? 'Create account' : 'Sign in'}<ArrowRight size={16} /></button>
      </form>
      <p className="auth-switch">{register ? 'Already have an account?' : 'New to TogetherFlix?'} <button onClick={() => { setRegister(!register); setError('') }}>{register ? 'Sign in' : 'Create your account'}</button></p>
      <div className="auth-privacy"><LockKeyhole size={13} /><span>Your rooms and shared movies stay private.</span></div>
    </motion.div></div></main>
}

function Dashboard({ user, onLogout, notify }: { user: User; onLogout: () => void; notify: (value: string) => void }) {
  const [rooms, setRooms] = useState<Room[]>([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [createBusy, setCreateBusy] = useState(false)
  const [joinToken, setJoinToken] = useState('')
  const [roomName, setRoomName] = useState('Friday movie night')
  const [error, setError] = useState('')
  const [invite, setInvite] = useState('')
  const navigate = useNavigate()
  const firstName = user.display_name.split(' ')[0]
  useEffect(() => { api<Room[]>('/api/rooms').then(setRooms).catch(() => {}).finally(() => setLoading(false)) }, [])
  async function createRoom(event: React.FormEvent) {
    event.preventDefault(); setError(''); setCreateBusy(true)
    try {
      const result = await api<CreatedRoom>('/api/rooms', { method: 'POST', body: JSON.stringify({ name: roomName }) })
      saveRoomToken(result.room.id, result.invitation_token)
      setInvite(`${window.location.origin}/room/${result.invitation_token}`)
      setRooms(prev => [result.room, ...prev])
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not create room.') } finally { setCreateBusy(false) }
  }
  async function joinRoom(event: React.FormEvent) {
    event.preventDefault(); setError('')
    const token = joinToken.trim().replace(/^.*\/room\//, '')
    try {
      const room = await api<Room>('/api/rooms/join', { method: 'POST', body: JSON.stringify({ invitation_token: token }) })
      saveRoomToken(room.id, token); navigate(`/room/${token}`)
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not join this room.') }
  }
  async function copyInvite() { try { await navigator.clipboard.writeText(invite); notify('Invitation link copied') } catch { notify('Copy the invitation link from the field') } }
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }), [])
  return <main className="dashboard-shell">
    <header className="dashboard-nav"><Link to="/" className="brand"><span className="brand-icon"><Clapperboard size={20} /></span><span>Together<span className="brand-accent">Flix</span></span></Link><div className="nav-right"><span className="dashboard-user"><span className="user-avatar">{user.display_name.slice(0, 1).toUpperCase()}</span><span>{user.display_name}</span></span><Link className="icon-button" to="/settings" title="Settings"><Settings size={16} /></Link><button className="icon-button" onClick={onLogout} title="Sign out"><LogOut size={17} /></button></div></header>
    <section className="dashboard-content page-wrap">
      <div className="dash-heading"><div><div className="eyebrow">YOUR PRIVATE CINEMA</div><h1>Hey, {firstName}<span className="heading-spark">✦</span></h1><p>Who’s joining you for movie night?</p></div><span className="date-chip"><Ticket size={14} /> Just the two of you</span></div>
      <div className="action-grid">
        <article className="action-card create-card"><div className="action-card-orb" /><div className="action-top"><span className="action-icon violet"><Plus size={20} /></span><span className="action-kicker">YOUR ROOM, YOUR RULES</span></div><div className="action-copy"><h2>Set the scene</h2><p>Create a private room and invite your favorite person.</p></div><button className="button primary" onClick={() => { setCreating(true); setInvite(''); setError('') }}>Create a room <ArrowRight size={15} /></button></article>
        <article className="action-card join-card"><div className="action-top"><span className="action-icon blue"><Link2 size={19} /></span><span className="action-kicker">GOT AN INVITATION?</span></div><div className="action-copy"><h2>Join their room</h2><p>Paste the private link your person sent you.</p></div><form className="join-inline" onSubmit={joinRoom}><input aria-label="Invitation link" placeholder="togetherflix.app/room/…" value={joinToken} onChange={e => setJoinToken(e.target.value)} required /><button aria-label="Join room" className="round-arrow"><ArrowRight size={17} /></button></form></article>
      </div>
      {error && <div className="form-error dash-error">{error}<button onClick={() => setError('')}><X size={14} /></button></div>}
      <div className="section-heading"><div><h2>Your movie nights</h2><span>{rooms.length ? `${rooms.length} recent room${rooms.length === 1 ? '' : 's'}` : 'Your shared spaces, all in one place'}</span></div><button className="text-button" onClick={() => api<Room[]>('/api/rooms').then(setRooms).catch(() => notify('Could not refresh rooms'))}>Refresh <ChevronDown size={14} /></button></div>
      {loading ? <div className="room-skeleton" /> : rooms.length ? <div className="room-grid">{rooms.map((room, index) => <div className="room-card" key={room.id} style={{ animationDelay: `${index * 70}ms` }}><button className="room-cover" onClick={() => { const stored = localStorage.getItem(`togetherflix.room.${room.id}`); if (stored) navigate(`/room/${stored}`); else notify('Open this room using the original invitation link') }}>
        {room.movie?.thumbnail_data ? <img src={room.movie.thumbnail_data} alt="" /> : <div className={`cover-art cover-${index % 4}`}><span><Film size={26} /></span><i /></div>}<span className="cover-play"><Play size={17} fill="currentColor" /></span></button><div className="room-card-info"><div><b>{room.name}</b><span>{room.movie?.title || 'Choose a movie to get started'}</span></div><div className="room-card-bottom"><span className="room-people"><span className="mini-avatar">{room.participants[0]?.display_name.slice(0,1) || '?'}</span><span className="mini-avatar second">{room.participants[1]?.display_name.slice(0,1) || '+'}</span>{room.participants.length}/2</span><span className="online-state"><i className={room.participants.some(p => p.online) ? 'live-dot' : ''} />{dateFormat.format(new Date(room.last_activity_at))}</span></div></div></div>)}</div> : <div className="empty-rooms"><div className="empty-icon"><Film size={23} /></div><h3>Your story starts here</h3><p>Make a room, send an invite, and settle in together.</p><button className="button outline" onClick={() => { setCreating(true); setError('') }}><Plus size={15} /> Create your first room</button></div>}
      <div className="dash-note"><LockKeyhole size={13} /><span>Every room is private. Your movie only plays for invited people.</span><ArrowDownRight size={14} /></div>
    </section>
    <AnimatePresence>{creating && <Modal title={invite ? 'Your room is ready' : 'Set up your room'} onClose={() => setCreating(false)}>
      {!invite ? <form className="modal-form" onSubmit={createRoom}><label>Give your night a name<div className="input-wrap"><Clapperboard size={16} /><input autoFocus maxLength={64} value={roomName} onChange={e => setRoomName(e.target.value)} /></div></label>{error && <div className="form-error">{error}</div>}<button className="button primary full" disabled={createBusy}>{createBusy ? 'Creating room…' : 'Create private room'} {!createBusy && <ArrowRight size={16} />}</button></form> : <div className="invite-ready"><div className="invite-check"><Check /></div><p>Send this private link to one person. It works only while this room is open.</p><label>INVITATION LINK<div className="copy-field"><input readOnly value={invite} /><button aria-label="Copy invitation" onClick={copyInvite}><Copy size={16} /></button></div></label><button className="button primary full" onClick={() => navigate(`/room/${invite.split('/room/')[1]}`)}>Enter your room <ArrowRight size={16} /></button><button className="text-button centered" onClick={() => { setCreating(false); setInvite('') }}>Done for now</button></div>}
    </Modal>}</AnimatePresence>
    <footer className="dashboard-footer page-wrap"><span>© 2026 TogetherFlix</span><span>For your favorite plus-one <Heart size={12} fill="currentColor" /></span></footer>
  </main>
}

function SettingsPage({ user, onUserUpdate, onLogout }: { user: User; onUserUpdate: (user: User) => void; onLogout: () => void }) {
  const [displayName, setDisplayName] = useState(user.display_name)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [cameraStatus, setCameraStatus] = useState('Not tested on this device')
  async function saveProfile(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setMessage('')
    try { const updated = await api<User>('/api/auth/me', { method: 'PATCH', body: JSON.stringify({ display_name: displayName }) }); onUserUpdate(updated); setDisplayName(updated.display_name); setMessage('Your profile has been updated.') }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save your profile.') } finally { setBusy(false) }
  }
  async function savePassword(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setMessage('')
    try { await api('/api/auth/password', { method: 'POST', body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }) }); setCurrentPassword(''); setNewPassword(''); setMessage('Your password has been changed.') }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not change your password.') } finally { setBusy(false) }
  }
  async function testCamera() {
    setCameraStatus('Requesting access…')
    try { const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true }); stream.getTracks().forEach(track => track.stop()); setCameraStatus('Camera and microphone are ready on this device.') }
    catch (reason) { setCameraStatus(reason instanceof DOMException && reason.name === 'NotAllowedError' ? 'Permission was denied. Allow camera and microphone access in your browser settings.' : 'No camera or microphone could be opened.') }
  }
  return <main className="dashboard-shell settings-shell"><header className="dashboard-nav"><Link to="/" className="brand"><span className="brand-icon"><Clapperboard size={20} /></span><span>Together<span className="brand-accent">Flix</span></span></Link><div className="nav-right"><Link className="button ghost small" to="/dashboard"><ArrowLeft size={14} /> Back to rooms</Link><button className="icon-button" onClick={onLogout} title="Sign out"><LogOut size={17} /></button></div></header><section className="settings-content page-wrap"><div className="eyebrow">YOUR ACCOUNT</div><h1>Settings</h1><p className="settings-intro">Keep your account and movie night setup up to date.</p>{message && <div className="settings-success"><Check size={15} />{message}</div>}{error && <div className="form-error settings-alert">{error}</div>}
    <div className="settings-grid"><form className="settings-card" onSubmit={saveProfile}><div className="settings-card-title"><span className="action-icon violet"><Users size={17} /></span><div><h2>Your profile</h2><p>The name your movie partner sees.</p></div></div><label>Display name<div className="input-wrap"><Users size={15} /><input required minLength={1} maxLength={48} value={displayName} onChange={e => setDisplayName(e.target.value)} /></div></label><label>Email address<div className="input-wrap readonly"><Mail size={15} /><input readOnly value={user.email} /></div></label><button className="button primary">{busy ? 'Saving…' : 'Save profile'} <ArrowRight size={14} /></button></form>
    <form className="settings-card" onSubmit={savePassword}><div className="settings-card-title"><span className="action-icon blue"><LockKeyhole size={16} /></span><div><h2>Change password</h2><p>Use at least 10 characters for the new password.</p></div></div><label>Current password<div className="input-wrap"><LockKeyhole size={15} /><input required type="password" autoComplete="current-password" value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} /></div></label><label>New password<div className="input-wrap"><LockKeyhole size={15} /><input required type="password" minLength={10} autoComplete="new-password" value={newPassword} onChange={e => setNewPassword(e.target.value)} /></div></label><button className="button outline">Update password <ArrowRight size={14} /></button></form>
    <section className="settings-card device-card"><div className="settings-card-title"><span className="action-icon violet"><Radio size={17} /></span><div><h2>Camera & microphone</h2><p>Check permissions before you enter a room.</p></div></div><div className="device-status"><span className="live-dot" />{cameraStatus}</div><button className="button outline" onClick={testCamera}><Radio size={15} /> Test devices</button><div className="settings-footnote"><LockKeyhole size={12} /> Media access is only used when you start a video call.</div></section>
    <section className="settings-card device-card"><div className="settings-card-title"><span className="action-icon blue"><ShieldCheckIcon /></span><div><h2>Private by default</h2><p>Only signed-in people with your room link can join.</p></div></div><div className="settings-footnote"><ShieldCheckIcon /> Your video files are stored on the configured TogetherFlix server and streamed only to current room members. The host can remove a shared movie at any time.</div></section></div>
  </section></main>
}

function ShieldCheckIcon() { return <LockKeyhole size={15} /> }

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return <motion.div className="modal-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}><motion.div className="modal-card" initial={{ opacity: 0, y: 16, scale: .98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 10, scale: .98 }}><div className="modal-heading"><div><span className="eyebrow">TOGETHERFLIX</span><h2>{title}</h2></div><button className="icon-button" onClick={onClose}><X size={17} /></button></div>{children}</motion.div></motion.div>
}

export default App
