import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { ArrowLeft, Check, ChevronDown, Copy, Expand, FileVideo2, Film, Link2, Maximize2, MessageCircle, Mic, MicOff, Minimize2, MoreHorizontal, Pause, Play, Plus, Send, Settings2, ShieldCheck, SkipBack, SkipForward, Subtitles, Users, Volume2, VolumeX, Webcam, X } from 'lucide-react'
import { api, apiUrl, clearToken, getRoomToken, getToken } from './api'
import type { ChatMessage, Room, User } from './types'
import { driftAction, targetPosition, type PlaybackEvent } from './sync'

type Props = { roomId: string; initialRoom: Room; user: User; notify: (value: string) => void; onExit: () => void }
type Signal = { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }
const formatTime = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = Math.floor(seconds % 60)
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}
const formatSize = (bytes: number) => bytes > 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`
export function RoomScreen({ roomId, initialRoom, user, notify, onExit }: Props) {
  const [room, setRoom] = useState(initialRoom)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [socketStatus, setSocketStatus] = useState<'connecting' | 'connected' | 'reconnecting' | 'offline'>('connecting')
  const [mediaUrl, setMediaUrl] = useState('')
  const [busyMedia, setBusyMedia] = useState(false)
  const [uploadPercent, setUploadPercent] = useState(0)
  const [error, setError] = useState('')
  const [messageText, setMessageText] = useState('')
  const [chatOpen, setChatOpen] = useState(true)
  const [unread, setUnread] = useState(0)
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null)
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null)
  const [micEnabled, setMicEnabled] = useState(false)
  const [cameraEnabled, setCameraEnabled] = useState(false)
  const [callError, setCallError] = useState('')
  const [callExpanded, setCallExpanded] = useState(false)
  const [volume, setVolume] = useState(0.85)
  const [currentTime, setCurrentTime] = useState(room.playback.position)
  const [duration, setDuration] = useState(room.movie?.duration_seconds || 0)
  const [playing, setPlaying] = useState(!room.playback.paused)
  const [previewTime, setPreviewTime] = useState<number | null>(null)
  const [positions, setPositions] = useState<{ local: { x: number; y: number }; remote: { x: number; y: number } }>({ local: { x: 18, y: 18 }, remote: { x: 18, y: 210 } })
  const [isTheater, setIsTheater] = useState(false)
  const [rateMenu, setRateMenu] = useState(false)
  const [mediaReady, setMediaReady] = useState(false)
  const [localReady, setLocalReady] = useState(false)
  const [lastSync, setLastSync] = useState('Synced')
  const videoRef = useRef<HTMLVideoElement>(null)
  const chatEndRef = useRef<HTMLDivElement>(null)
  const chatInputRef = useRef<HTMLInputElement>(null)
  const chatOpenRef = useRef(chatOpen)
  const socketRef = useRef<WebSocket | null>(null)
  const pcRef = useRef<RTCPeerConnection | null>(null)
  const localStreamRef = useRef<MediaStream | null>(null)
  const ignorePlaybackRef = useRef(false)
  const lastSequenceRef = useRef(room.playback.sequence)
  const playbackDebounceRef = useRef<number | null>(null)
  const reconnectRef = useRef(0)
  const reconnectTimer = useRef<number | null>(null)
  const streamRetry = useRef(false)
  const makingOfferRef = useRef(false)
  const ignoreOfferRef = useRef(false)
  const pendingCandidates = useRef<RTCIceCandidateInit[]>([])
  const roomToken = getRoomToken(roomId)
  const host = room.host_user_id === user.id
  const guest = room.participants.find(person => person.id !== user.id)
  const guestRef = useRef(guest)
  const partnerWasOnline = useRef(false)
  const wsUrl = useMemo(() => {
    const apiRoot = apiUrl('/api/ws/rooms/' + roomId)
    const root = new URL(apiRoot, window.location.origin).toString().replace(/^http/, 'ws')
    const query = new URLSearchParams({ token: getToken(), roomToken })
    return `${root}?${query.toString()}`
  }, [roomId, roomToken])

  const sendSocket = useCallback((payload: object) => {
    const socket = socketRef.current
    if (socket?.readyState !== WebSocket.OPEN) return false
    try { socket.send(JSON.stringify(payload)); return true } catch { return false }
  }, [])

  const refreshRoom = useCallback(async () => {
    try { const fresh = await api<Room>(`/api/rooms/${roomId}`, {}, roomToken); setRoom(fresh); if (fresh.movie) setDuration(fresh.movie.duration_seconds || 0) } catch { /* the current room view remains useful while the connection recovers */ }
  }, [roomId, roomToken])

  const fetchStream = useCallback(async () => {
    if (!room.movie) { setMediaUrl(''); return }
    try {
      const ticket = await api<{ url: string; expires_in: number }>(`/api/rooms/${roomId}/media-ticket`, {}, roomToken)
      setMediaUrl(new URL(apiUrl(ticket.url), window.location.origin).toString())
      streamRetry.current = false
      setError('')
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'The movie stream is unavailable.') }
  }, [roomId, roomToken, room.movie?.id])

  useEffect(() => { refreshRoom(); api<ChatMessage[]>(`/api/rooms/${roomId}/messages`, {}, roomToken).then(setMessages).catch(() => {}) }, [refreshRoom, roomId, roomToken])
  useEffect(() => { fetchStream() }, [fetchStream])

  const applyPlayback = useCallback((event: PlaybackEvent) => {
    const video = videoRef.current
    if (!video) return
    const target = targetPosition(event)
    const action = driftAction(video.currentTime || 0, target)
    ignorePlaybackRef.current = true
    if (action === 'seek') video.currentTime = target
    video.playbackRate = event.rate
    if (event.paused) video.pause()
    else if (video.paused) video.play().catch(() => setError('Tap play once to let your browser start synchronized playback.'))
    setPlaying(!event.paused)
    if (action === 'adjust' && !event.paused) {
      const adjustedRate = Math.max(0.93, Math.min(1.07, event.rate + (target > video.currentTime ? 0.05 : -0.05)))
      video.playbackRate = adjustedRate
      window.setTimeout(() => { if (videoRef.current?.playbackRate === adjustedRate) videoRef.current.playbackRate = event.rate }, 2600)
    }
    setTimeout(() => { ignorePlaybackRef.current = false }, 140)
    setLastSync(action === 'seek' ? 'Re-synced' : 'Synced')
  }, [])

  useEffect(() => {
    let stopped = false
    let socket: WebSocket | null = null
    let peer: RTCPeerConnection | null = null
    let retryDelay = 1000
    let openTimer = 0
    const connect = async () => {
      if (stopped) return
      setSocketStatus(reconnectRef.current ? 'reconnecting' : 'connecting')
      const ice = await api<{ ice_servers: RTCIceServer[] }>(`/api/rooms/${roomId}/ice-configuration`, {}, roomToken).catch(() => ({ ice_servers: [{ urls: 'stun:stun.l.google.com:19302' }] }))
      if (stopped) return
      socket = new WebSocket(wsUrl)
      socketRef.current = socket
      socket.onopen = () => {
        if (stopped) return
        reconnectRef.current = 0; retryDelay = 1000; setSocketStatus('connected')
        peer = new RTCPeerConnection({ iceServers: ice.ice_servers }); pcRef.current = peer
        const remote = new MediaStream(); setRemoteStream(remote)
        peer.addTransceiver('audio', { direction: 'recvonly' }); peer.addTransceiver('video', { direction: 'recvonly' })
        const existingLocal = localStreamRef.current
        if (existingLocal) {
          for (const track of existingLocal.getTracks()) {
            const transceiver = peer.getTransceivers().find(item => item.receiver.track.kind === track.kind)
            if (transceiver) { void transceiver.sender.replaceTrack(track); transceiver.direction = 'sendrecv' }
          }
        }
        peer.ontrack = event => {
          const incoming = event.streams[0]?.getTracks() || [event.track]
          incoming.forEach(track => { if (!remote.getTracks().some(item => item.id === track.id)) remote.addTrack(track) })
          setRemoteStream(new MediaStream(remote.getTracks()))
        }
        peer.onicecandidate = event => { const target = guestRef.current; if (event.candidate && target) sendSocket({ type: 'signal', target_user_id: target.id, data: { candidate: event.candidate.toJSON() } }) }
        peer.onconnectionstatechange = () => {
          if (peer?.connectionState === 'failed') {
            setCallError('Video connection needs help. Checking another route…')
            const target = guestRef.current
            if (target && peer.signalingState === 'stable') {
              void peer.createOffer({ iceRestart: true }).then(offer => peer?.setLocalDescription(offer)).then(() => {
                if (peer?.localDescription) sendSocket({ type: 'signal', target_user_id: target.id, data: { description: peer.localDescription } })
              }).catch(() => setCallError('Video connection failed. Check your internet or configure a TURN server.'))
            }
          }
          else if (peer?.connectionState === 'connected') setCallError('')
        }
        peer.onnegotiationneeded = async () => {
          const target = guestRef.current
          if (!peer || !target || !localStreamRef.current || peer.signalingState !== 'stable') return
          try { makingOfferRef.current = true; await peer.setLocalDescription(); sendSocket({ type: 'signal', target_user_id: target.id, data: { description: peer.localDescription } }) }
          catch { /* a simultaneous negotiation can be retried after the next camera state change */ }
          finally { makingOfferRef.current = false }
        }
      }
      socket.onmessage = async (event) => {
        let payload: any
        try { payload = JSON.parse(event.data) } catch { return }
        if (payload.type === 'snapshot' || payload.type === 'room') {
          if (payload.type === 'snapshot') {
            api<ChatMessage[]>(`/api/rooms/${roomId}/messages`, {}, roomToken).then(history => {
              setMessages(old => {
                const byId = new Map([...history, ...old].map(message => [message.id, message]))
                return [...byId.values()].sort((a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true })).slice(-100)
              })
            }).catch(() => {})
          }
          const playbackFresh = !payload.room.playback || payload.room.playback.sequence >= lastSequenceRef.current
          if (payload.room.playback && playbackFresh) lastSequenceRef.current = payload.room.playback.sequence
          setRoom(old => playbackFresh || !payload.room.playback ? payload.room : { ...payload.room, playback: old.playback })
          if (payload.room.movie?.id !== room.movie?.id) { setDuration(payload.room.movie?.duration_seconds || 0); setMediaUrl(''); setMediaReady(false); setPlaying(false); setCurrentTime(0); videoRef.current?.pause() }
          if (payload.room.playback && playbackFresh) applyPlayback({ ...payload.room.playback, action: payload.room.playback.paused ? 'pause' : 'play' })
        } else if (payload.type === 'presence') {
          setRoom(old => ({ ...old, participants: old.participants.map(person => ({ ...person, online: payload.online_user_ids.includes(person.id) })) }))
          const target = guestRef.current
          const partnerOnline = Boolean(target && payload.online_user_ids.includes(target.id))
          if (partnerOnline && !partnerWasOnline.current && target && user.id < target.id && peer?.signalingState === 'stable') {
            try {
              peer.restartIce()
              await peer.setLocalDescription(await peer.createOffer())
              sendSocket({ type: 'signal', target_user_id: target.id, data: { description: peer.localDescription } })
            } catch { /* a later presence event or camera change can retry the offer */ }
          }
          partnerWasOnline.current = partnerOnline
        } else if (payload.type === 'playback') {
          if (payload.sequence <= lastSequenceRef.current) return
          lastSequenceRef.current = payload.sequence
          setRoom(old => ({ ...old, playback: { ...old.playback, ...payload } }))
          if (payload.user_id !== user.id) {
            applyPlayback(payload)
          }
        } else if (payload.type === 'chat') {
          setMessages(old => [...old.slice(-99), payload.message])
          if (!chatOpenRef.current && payload.message.user_id !== user.id) setUnread(count => count + 1)
        } else if (payload.type === 'signal') {
          if (!peer) return
          const data: Signal = payload.data
          try {
            if (data.description) {
              const description = data.description
              const offerCollision = description.type === 'offer' && (makingOfferRef.current || peer.signalingState !== 'stable')
              const polite = user.id > (guestRef.current?.id ?? user.id)
              ignoreOfferRef.current = !polite && offerCollision
              if (ignoreOfferRef.current) return
              await peer.setRemoteDescription(description)
              if (description.type === 'offer') {
                await peer.setLocalDescription()
                sendSocket({ type: 'signal', target_user_id: payload.from_user_id, data: { description: peer.localDescription } })
              }
              for (const candidate of pendingCandidates.current.splice(0)) await peer.addIceCandidate(candidate)
            } else if (data.candidate) {
              if (peer.remoteDescription) await peer.addIceCandidate(data.candidate)
              else pendingCandidates.current.push(data.candidate)
            }
          } catch { if (!ignoreOfferRef.current) setCallError('The video call could not connect. Try turning your camera off and on.') }
        } else if (payload.type === 'closed') {
          setError(payload.message || 'This room has closed.'); videoRef.current?.pause()
        } else if (payload.type === 'error') setError(payload.message)
      }
      socket.onclose = (event) => {
        peer?.close(); peer = null; pcRef.current = null
        setRemoteStream(null)
        if (stopped) return
        if (event.code === 4401) {
          clearToken(); window.dispatchEvent(new Event('togetherflix:unauthorized'))
          return
        }
        if (event.code === 4004) { setSocketStatus('offline'); return }
        if (event.code === 4001) { setSocketStatus('offline'); setError('This room is open in another tab for your account.'); return }
        partnerWasOnline.current = false
        setSocketStatus('reconnecting'); reconnectRef.current += 1
        reconnectTimer.current = window.setTimeout(() => { void connect() }, retryDelay)
        retryDelay = Math.min(15000, retryDelay * 1.8)
      }
      socket.onerror = () => { socket?.close() }
    }
    openTimer = window.setTimeout(() => { void connect() }, 0)
    return () => {
      stopped = true; window.clearTimeout(openTimer)
      if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current)
      socket?.close(); peer?.close(); pcRef.current = null
    }
  }, [wsUrl, roomId, user.id, applyPlayback, sendSocket])

  useEffect(() => { if (cameraStream && localStreamRef.current && cameraStream !== localStreamRef.current) localStreamRef.current = cameraStream }, [cameraStream])
  useEffect(() => { chatOpenRef.current = chatOpen }, [chatOpen])
  useEffect(() => { guestRef.current = guest }, [guest])
  useEffect(() => { if (!chatOpen) return; chatEndRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages, chatOpen])
  useEffect(() => { const video = videoRef.current; if (video) video.volume = volume }, [volume])
  useEffect(() => {
    const timer = window.setInterval(() => sendSocket({ type: 'ping' }), 30_000)
    return () => window.clearInterval(timer)
  }, [sendSocket])

  function sendPlayback(action: PlaybackEvent['action'], position?: number, rate?: number) {
    const video = videoRef.current
    if (!video) return
    sendSocket({ type: 'playback', action, position: position ?? video.currentTime, rate: rate ?? video.playbackRate })
  }
  function onVideoPlay() { setPlaying(true); if (!ignorePlaybackRef.current) sendPlayback('play') }
  function onVideoPause() { setPlaying(false); if (!ignorePlaybackRef.current) sendPlayback('pause') }
  function onVideoSeek() {
    setCurrentTime(videoRef.current?.currentTime || 0)
    if (ignorePlaybackRef.current) return
    if (playbackDebounceRef.current) window.clearTimeout(playbackDebounceRef.current)
    playbackDebounceRef.current = window.setTimeout(() => sendPlayback('seek'), 160)
  }
  async function seekBy(amount: number) {
    const video = videoRef.current
    if (!video) return
    const target = Math.min(video.duration || duration || Infinity, Math.max(0, video.currentTime + amount))
    video.currentTime = target; setCurrentTime(target); sendPlayback('seek', target)
  }
  async function togglePlay() {
    const video = videoRef.current
    if (!video) return
    try { if (video.paused) await video.play(); else video.pause() } catch { setError('Your browser could not play this movie. Check the file format or tap play again.') }
  }

  async function makeThumbnail(file: File): Promise<string | null> {
    let url = ''
    try {
      const video = document.createElement('video'); url = URL.createObjectURL(file)
      video.preload = 'metadata'; video.muted = true; video.src = url
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => resolve(), 5000)
        video.onloadedmetadata = () => {
          if (!Number.isFinite(video.duration) || video.duration <= 0) { window.clearTimeout(timeout); resolve(); return }
          video.currentTime = Math.min(1, video.duration / 3)
        }
        video.onseeked = () => { window.clearTimeout(timeout); resolve() }
        video.onerror = () => { window.clearTimeout(timeout); reject() }
      })
      const canvas = document.createElement('canvas'); canvas.width = 480; canvas.height = 270
      canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/jpeg', .72)
    } catch { return null } finally { if (url) URL.revokeObjectURL(url) }
  }
  async function selectMovie(file?: File) {
    if (!file) return
    const allowed = /\.(mp4|m4v|webm|ogv|ogg)$/i
    if (!allowed.test(file.name)) { setError('Choose an MP4, WebM, or Ogg video file.'); return }
    setBusyMedia(true); setUploadPercent(0); setError('')
    const provisionalUrl = URL.createObjectURL(file)
    const probe = document.createElement('video'); probe.preload = 'metadata'; probe.src = provisionalUrl
    const durationValue = await new Promise<number>(resolve => {
      const timeout = window.setTimeout(() => resolve(0), 8000)
      probe.onloadedmetadata = () => { window.clearTimeout(timeout); resolve(Number.isFinite(probe.duration) ? probe.duration : 0) }
      probe.onerror = () => { window.clearTimeout(timeout); resolve(0) }
    })
    const thumbnail = await makeThumbnail(file)
    const data = new FormData(); data.append('file', file); data.append('metadata', JSON.stringify({ title: file.name.replace(/\.[^.]+$/, ''), duration_seconds: durationValue, thumbnail_data: thumbnail }))
    const xhr = new XMLHttpRequest(); xhr.open('POST', apiUrl(`/api/rooms/${roomId}/media`)); xhr.setRequestHeader('Authorization', `Bearer ${getToken()}`); xhr.setRequestHeader('X-Room-Token', roomToken)
    xhr.upload.onprogress = event => { if (event.lengthComputable) setUploadPercent(Math.round(event.loaded / event.total * 100)) }
    xhr.onload = () => {
      URL.revokeObjectURL(provisionalUrl)
      try { const body = JSON.parse(xhr.responseText); if (xhr.status < 200 || xhr.status >= 300) throw new Error(body.detail || 'Upload failed.'); setRoom(old => ({ ...old, movie: body, playback: { ...old.playback, position: 0, paused: true, rate: 1 } })); setDuration(body.duration_seconds || 0); setMediaReady(false); setPlaying(false); setCurrentTime(0); notify('Movie added to your room') }
      catch (reason) { setError(reason instanceof Error ? reason.message : 'Upload failed.') }
      setBusyMedia(false)
    }
    xhr.onerror = () => { URL.revokeObjectURL(provisionalUrl); setError('The upload was interrupted. Check your connection and try again.'); setBusyMedia(false) }
    xhr.send(data)
  }
  async function stopSharing() {
    if (!window.confirm('Stop sharing this movie? Your guest will no longer be able to play it.')) return
    try { await api(`/api/rooms/${roomId}/media`, { method: 'DELETE' }, roomToken); setRoom(old => ({ ...old, movie: null, playback: { ...old.playback, position: 0, paused: true, movie_id: null } })); setMediaUrl(''); notify('Movie sharing stopped') }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not stop sharing.') }
  }
  async function closeRoom() {
    if (!window.confirm('Close this private room? Everyone will be disconnected and the shared movie will be removed.')) return
    try { await api(`/api/rooms/${roomId}`, { method: 'DELETE' }, roomToken); onExit() } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not close room.') }
  }
  async function copyInvite() { try { await navigator.clipboard.writeText(window.location.href); notify('Invitation link copied') } catch { notify('Select and copy the room link from your browser') } }
  function sendChat(event: React.FormEvent) {
    event.preventDefault(); const body = messageText.trim()
    if (!body) return
    if (body.length > 2000) { setError('Messages can be up to 2000 characters.'); return }
    if (!sendSocket({ type: 'chat', body })) { setError('The room is reconnecting. Your message is still here; send it again when the connection returns.'); return }
    setMessageText('')
  }
  async function enableCamera() {
    try {
      setCallError('')
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true })
      const peer = pcRef.current
      if (peer) {
        const audioSender = peer.getTransceivers().find(item => item.receiver.track.kind === 'audio')
        const videoSender = peer.getTransceivers().find(item => item.receiver.track.kind === 'video')
        const audio = stream.getAudioTracks()[0], video = stream.getVideoTracks()[0]
        if (audioSender && audio) { await audioSender.sender.replaceTrack(audio); audioSender.direction = 'sendrecv' }
        if (videoSender && video) { await videoSender.sender.replaceTrack(video); videoSender.direction = 'sendrecv' }
      }
      localStreamRef.current?.getTracks().forEach(track => track.stop())
      localStreamRef.current = stream; setCameraStream(stream); setMicEnabled(true); setCameraEnabled(true); setLocalReady(true)
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === 'NotAllowedError') setCallError('Camera or microphone access was denied. Allow access in your browser settings, then try again.')
      else if (reason instanceof DOMException && reason.name === 'NotFoundError') setCallError('No camera or microphone was found on this device.')
      else setCallError('Could not start the camera. Check that another app is not using it.')
    }
  }
  function toggleMic() {
    const next = !micEnabled; localStreamRef.current?.getAudioTracks().forEach(track => { track.enabled = next }); setMicEnabled(next)
  }
  function toggleCamera() {
    const next = !cameraEnabled; localStreamRef.current?.getVideoTracks().forEach(track => { track.enabled = next }); setCameraEnabled(next)
  }
  async function switchCamera() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices(); const cameras = devices.filter(device => device.kind === 'videoinput')
      if (cameras.length < 2) { setCallError('Only one camera is available on this device.'); return }
      const current = localStreamRef.current?.getVideoTracks()[0]?.getSettings().deviceId
      const next = cameras[(cameras.findIndex(device => device.deviceId === current) + 1) % cameras.length]
      const stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: next.deviceId } }, audio: false })
      const track = stream.getVideoTracks()[0]; const transceiver = pcRef.current?.getTransceivers().find(item => item.receiver.track.kind === 'video')
      await transceiver?.sender.replaceTrack(track)
      const old = localStreamRef.current?.getVideoTracks()[0]
      if (old) { localStreamRef.current?.removeTrack(old); old.stop() }
      localStreamRef.current?.addTrack(track); setCameraStream(new MediaStream(localStreamRef.current?.getTracks() || []))
    } catch { setCallError('Could not switch cameras. Check your camera permission.') }
  }
  function dragBubble(which: 'local' | 'remote', event: React.PointerEvent<HTMLDivElement>) {
    const parent = event.currentTarget.parentElement
    if (!parent) return
    const startX = event.clientX, startY = event.clientY, initial = positions[which]
    event.currentTarget.setPointerCapture(event.pointerId)
    const move = (moveEvent: PointerEvent) => {
      const bounds = parent.getBoundingClientRect()
      const maxX = bounds.width - 190, maxY = bounds.height - 126
      setPositions(old => ({ ...old, [which]: { x: Math.min(maxX, Math.max(8, initial.x + moveEvent.clientX - startX)), y: Math.min(maxY, Math.max(8, initial.y + moveEvent.clientY - startY)) } }))
    }
    const stop = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', stop)
  }
  function fullscreen() {
    const target = document.querySelector('.theater-shell') as HTMLElement
    if (!document.fullscreenElement) target?.requestFullscreen().catch(() => setError('Fullscreen is not available in this browser.'))
    else document.exitFullscreen()
  }
  const chatButton = () => { setChatOpen(value => !value); setUnread(0) }
  const unreadLabel = unread > 9 ? '9+' : String(unread)

  return <main className={`room-shell ${isTheater ? 'theater-mode' : ''}`}>
    <header className="room-nav"><button className="room-back" onClick={onExit}><ArrowLeft size={17} /><span>Dashboard</span></button><div className="room-nav-center"><Link2 size={14} /><span>{room.name}</span><span className="room-id">· ROOM {room.id.slice(0,8).toUpperCase()}</span></div><div className="room-nav-actions"><span className={`connection-chip ${socketStatus}`}><i />{socketStatus === 'connected' ? 'Connected' : socketStatus === 'connecting' ? 'Connecting' : socketStatus === 'reconnecting' ? 'Reconnecting' : 'Offline'}</span><button className="button ghost small invite-button" onClick={copyInvite}><Copy size={14} /> Invite</button><button className="icon-button room-more" title="More room options" onClick={host ? closeRoom : onExit}><MoreHorizontal size={19} /></button></div></header>
    <div className={`room-layout ${chatOpen ? '' : 'chat-collapsed'}`}>
      <section className="theater-column">
        <div className="theater-shell">
          <div className={`theater-stage ${room.movie ? 'has-movie' : ''}`}>
            <div className="stage-sheen" />
            {room.movie && mediaUrl ? <video ref={videoRef} src={mediaUrl} className="movie-video" playsInline onPlay={onVideoPlay} onPause={onVideoPause} onSeeking={onVideoSeek} onTimeUpdate={event => setCurrentTime(event.currentTarget.currentTime)} onLoadedMetadata={event => { setDuration(event.currentTarget.duration || room.movie?.duration_seconds || 0); setMediaReady(true) }} onError={() => { if (!streamRetry.current) { streamRetry.current = true; fetchStream() } else setError('The movie stream stopped. Check your connection or ask the host to re-share the file.') }} /> : null}
            {!room.movie && <div className="empty-stage"><div className="stage-aurora"><i /><i /><i /></div><span className="stage-icon"><Film size={28} /></span><span className="eyebrow">YOUR PRIVATE CINEMA</span><h1>The best stories<br />are shared.</h1><p>{host ? 'Add a movie from your device to get this night started.' : 'Your person can add a movie whenever they’re ready.'}</p>{host && <><label className={`button primary ${busyMedia ? 'disabled' : ''}`}><Plus size={16} /> Add a movie<input type="file" accept="video/mp4,video/webm,video/ogg,.m4v,.ogv" hidden disabled={busyMedia} onChange={event => { selectMovie(event.currentTarget.files?.[0]); event.currentTarget.value = '' }} /></label><span className="stage-small-note"><ShieldCheck size={13} /> Shared privately with this room</span></>}</div>}
            {room.movie && !mediaReady && <div className="player-loader"><span className="spinner light" /><span>Preparing your movie…</span></div>}
            {room.movie && !playing && mediaReady && <button className="big-play" aria-label="Play movie" onClick={togglePlay}><Play size={25} fill="currentColor" /></button>}
            {room.movie && <div className="movie-topline"><div className="movie-tag"><span className="live-dot" /> WATCHING TOGETHER</div>{host && <div className="movie-actions"><button className="mini-action" onClick={stopSharing}><X size={13} /> Stop sharing</button></div>}</div>}
            {room.movie && busyMedia && <div className="upload-overlay"><div className="upload-card"><span className="upload-icon"><FileVideo2 size={21} /></span><b>Uploading your movie</b><span>{uploadPercent}% · Keep this tab open</span><div className="upload-track"><i style={{ width: `${uploadPercent}%` }} /></div></div></div>}
            {guest && <>
              <div className="video-bubble remote-bubble" style={{ left: positions.remote.x, top: positions.remote.y, zIndex: callExpanded ? 8 : 5, width: callExpanded ? Math.min(290, window.innerWidth - 40) : undefined, height: callExpanded ? 190 : undefined }} onPointerDown={event => dragBubble('remote', event)}>
                <div className="bubble-video">{remoteStream && remoteStream.getVideoTracks().length ? <video autoPlay playsInline ref={node => { if (node && node.srcObject !== remoteStream) node.srcObject = remoteStream }} /> : <div className="bubble-placeholder"><span>{guest.display_name.slice(0,1).toUpperCase()}</span><i className={guest.online ? 'live-dot' : ''} /></div>}</div><div className="bubble-caption"><span>{guest.display_name} {guest.role === 'host' ? '· host' : ''}</span><span className={`tiny-connection ${guest.online ? 'online' : ''}`} /></div><button className="bubble-expand" title={callExpanded ? "Minimize video bubble" : "Expand video bubble"} onPointerDown={e => e.stopPropagation()} onClick={() => setCallExpanded(!callExpanded)}>{callExpanded ? <Minimize2 size={13} /> : <Expand size={13} />}</button>
              </div>
            </>}
            <div className="video-bubble local-bubble" style={{ left: positions.local.x, top: positions.local.y, zIndex: 6 }} onPointerDown={event => dragBubble('local', event)}>
              <div className="bubble-video">{cameraStream && cameraEnabled ? <video autoPlay muted playsInline ref={node => { if (node && node.srcObject !== cameraStream) node.srcObject = cameraStream }} /> : <div className="bubble-placeholder self"><span>{user.display_name.slice(0,1).toUpperCase()}</span><i /></div>}</div><div className="bubble-caption"><span>You</span>{!micEnabled && <MicOff size={11} />}</div><button className="bubble-expand" title="Switch camera" disabled={!localReady} onPointerDown={e => e.stopPropagation()} onClick={switchCamera}><Webcam size={13} /></button>
            </div>
            {room.movie && <div className="stage-bottom-gradient" />}
          </div>
          {room.movie && <div className="playback-bar">
            <div className="seek-wrap"><input aria-label="Movie position" type="range" min={0} max={duration || 100} step="0.1" value={Math.min(previewTime ?? currentTime, duration || 100)} style={{ '--range-progress': `${((previewTime ?? currentTime) / (duration || 1)) * 100}%` } as React.CSSProperties} onChange={event => { const next = Number(event.target.value); setPreviewTime(next); if (videoRef.current) videoRef.current.currentTime = next }} onMouseUp={() => { if (previewTime !== null) { sendPlayback('seek', previewTime); setPreviewTime(null) } }} onTouchEnd={() => { if (previewTime !== null) { sendPlayback('seek', previewTime); setPreviewTime(null) } }} onKeyUp={() => { if (previewTime !== null) { sendPlayback('seek', previewTime); setPreviewTime(null) } }} /><div className="time-label"><span>{formatTime(previewTime ?? currentTime)}</span><span>{duration ? formatTime(duration) : '—:—'}</span></div></div>
            <div className="playback-controls"><div className="control-group"><button className="player-icon" title="Back 10 seconds" onClick={() => seekBy(-10)}><SkipBack size={16} /><small>10</small></button><button className="player-play" aria-label={playing ? 'Pause' : 'Play'} onClick={togglePlay}>{playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}</button><button className="player-icon" title="Forward 10 seconds" onClick={() => seekBy(10)}><SkipForward size={16} /><small>10</small></button><span className="control-time">{formatTime(currentTime)} <i>/</i> {duration ? formatTime(duration) : '—:—'}</span></div>
              <div className="control-group right-controls"><span className="sync-state"><i /> {lastSync}</span><div className="volume-control"><button className="player-icon" title="Mute" onClick={() => setVolume(volume > 0 ? 0 : .85)}>{volume ? <Volume2 size={17} /> : <VolumeX size={17} />}</button><input aria-label="Volume" type="range" min="0" max="1" step=".01" value={volume} onChange={event => setVolume(Number(event.target.value))} /></div><div className="rate-wrap"><button className="speed-button" onClick={() => setRateMenu(!rateMenu)}>{room.playback.rate.toFixed(2).replace(/0$/, '')}× <ChevronDown size={12} /></button>{rateMenu && <div className="rate-menu">{[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map(rate => <button key={rate} className={room.playback.rate === rate ? 'active' : ''} onClick={() => { if (videoRef.current) videoRef.current.playbackRate = rate; sendPlayback('rate', videoRef.current?.currentTime, rate); setRoom(old => ({ ...old, playback: { ...old.playback, rate } })); setRateMenu(false) }}>{rate === 1 ? 'Normal' : `${rate}×`}</button>)}</div>}</div><button className="player-icon fullscreen-button" onClick={fullscreen} title="Fullscreen"><Maximize2 size={16} /></button></div>
            </div>
          </div>}
        </div>
        <div className="movie-details-row"><div className="movie-detail-left"><div className="poster-thumb">{room.movie?.thumbnail_data ? <img src={room.movie.thumbnail_data} alt="" /> : <span><Film size={17} /></span>}</div><div className="movie-detail-text"><h2>{room.movie?.title || room.name}</h2><span>{room.movie ? `${formatTime(room.movie.duration_seconds || duration)} · ${formatSize(room.movie.size_bytes)} · Shared by ${room.participants.find(p => p.role === 'host')?.display_name || 'your host'}` : 'A little cinema, just for the two of you'}</span></div></div><div className="room-members"><div className="member-pill"><span className="member-dot online" />{user.display_name} <i>you</i></div><div className="member-pill"><span className={`member-dot ${guest?.online ? 'online' : ''}`} />{guest?.display_name || 'Waiting for your person'} <i>{guest?.online ? 'here' : 'offline'}</i></div><span className="member-count"><Users size={14} /> {room.participants.length}/2</span></div></div>
        {!room.movie && <div className="waiting-note"><span className="waiting-pulse"><span /></span><span>{guest?.online ? `${guest.display_name} is here. Pick something good.` : 'Your person will show up here when they join.'}</span></div>}
        {room.movie && host && !busyMedia && <div className="replace-movie"><label className="text-button"><Plus size={14} /> Change movie<input type="file" hidden accept="video/mp4,video/webm,video/ogg,.m4v,.ogv" onChange={event => { selectMovie(event.currentTarget.files?.[0]); event.currentTarget.value = '' }} /></label><span>MP4, WebM or Ogg · up to 30 GB</span></div>}
        {callError && <div className="call-error"><span><Webcam size={14} /> {callError}</span><button onClick={() => setCallError('')}><X size={14} /></button></div>}
        {error && <div className="room-error"><span>{error}</span><button onClick={() => setError('')}><X size={14} /></button></div>}
        <div className="call-tools"><div className="call-controls"><button className={`call-control ${micEnabled ? 'active' : ''}`} onClick={localReady ? toggleMic : enableCamera} title={micEnabled ? 'Mute microphone' : 'Turn on microphone'}>{micEnabled ? <Mic size={16} /> : <MicOff size={16} />}<span>{micEnabled ? 'Mic on' : 'Start call'}</span></button><button className={`call-control ${cameraEnabled ? 'active' : ''}`} onClick={localReady ? toggleCamera : enableCamera} title={cameraEnabled ? 'Turn camera off' : 'Turn camera on'}>{cameraEnabled ? <Webcam size={16} /> : <Webcam size={16} />}<span>{cameraEnabled ? 'Camera on' : 'Camera off'}</span></button><button className="call-control" disabled={!localReady} onClick={switchCamera} title="Switch camera"><Settings2 size={16} /><span>Flip</span></button><span className="call-divider" /><button className="call-control" onClick={() => setIsTheater(!isTheater)} title="Toggle theater mode"><Subtitles size={16} /><span>Theater mode</span></button></div><button className={`call-chat-toggle ${chatOpen ? 'active' : ''}`} onClick={chatButton}><MessageCircle size={16} /><span>Chat</span>{unread > 0 && <i>{unreadLabel}</i>}</button></div>
      </section>
      <AnimatePresence initial={false}>{chatOpen && <motion.aside className="chat-panel" initial={{ opacity: 0, x: 18 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 18 }} transition={{ duration: .2 }}><div className="chat-header"><div><span className="chat-title-icon"><MessageCircle size={15} /></span><div><h3>Room chat</h3><span>Just between you two</span></div></div><div className="chat-online"><i className={guest?.online ? 'live-dot' : ''} />{guest?.online ? 'Here now' : 'Away'}</div><button className="icon-button close-chat" title="Close chat" onClick={chatButton}><X size={16} /></button></div><div className="chat-content">
          <div className="chat-intro"><span className="chat-lock"><ShieldCheck size={15} /></span><b>A little space for reactions.</b><span>This chat stays in your private room.</span></div>
          {messages.length === 0 && <div className="chat-empty"><span>🍿</span><p>Nothing here yet.<br />Break the ice with a hello.</p></div>}
          {messages.map(message => <div key={message.id} className={`chat-message ${message.user_id === user.id ? 'own' : ''}`}><span className="chat-avatar">{message.sender_name.slice(0,1).toUpperCase()}</span><div className="message-body"><div className="message-meta"><b>{message.user_id === user.id ? 'You' : message.sender_name}</b><span>{new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(message.created_at))}</span></div><p>{message.body}</p>{message.delivery && <small><Check size={10} /> Delivered</small>}</div></div>)}<div ref={chatEndRef} />
        </div><form className="chat-compose" onSubmit={sendChat}><div className="emoji-row">{['😂','❤️','😍','😮','🍿','👏'].map(emoji => <button type="button" key={emoji} onClick={() => setMessageText(old => old + emoji)}>{emoji}</button>)}</div><div className="compose-input"><input ref={chatInputRef} maxLength={2000} placeholder="Say something sweet…" value={messageText} onChange={e => setMessageText(e.target.value)} /><button aria-label="Send message" disabled={!messageText.trim()}><Send size={15} /></button></div><span className="chat-private"><LockKeyholeIcon /> Your messages are private to this room</span></form></motion.aside>}</AnimatePresence>
    </div>
  </main>
}

function LockKeyholeIcon() { return <ShieldCheck size={11} /> }
