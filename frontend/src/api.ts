import type { ChatMessage, Room, User } from './types'

const API_BASE = import.meta.env.VITE_API_BASE_URL || ''
export const apiUrl = (path: string) => `${API_BASE}${path}`

export function getToken() { return localStorage.getItem('togetherflix.access') || '' }
export function setToken(token: string) { localStorage.setItem('togetherflix.access', token) }
export function clearToken() { localStorage.removeItem('togetherflix.access') }
export function saveRoomToken(roomId: string, token: string) { localStorage.setItem(`togetherflix.room.${roomId}`, token) }
export function getRoomToken(roomId: string) { return localStorage.getItem(`togetherflix.room.${roomId}`) || '' }

export async function api<T>(path: string, options: RequestInit = {}, roomToken?: string): Promise<T> {
  const headers = new Headers(options.headers)
  const access = getToken()
  if (access) headers.set('Authorization', `Bearer ${access}`)
  if (roomToken) headers.set('X-Room-Token', roomToken)
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  const response = await fetch(apiUrl(path), { ...options, headers })
  if (!response.ok) {
    let detail = 'Something went wrong. Please try again.'
    try { const body = await response.json(); detail = body.detail || detail } catch { /* response has no JSON body */ }
    if (response.status === 401) {
      clearToken()
      window.dispatchEvent(new Event('togetherflix:unauthorized'))
    }
    throw new Error(detail)
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

export type AuthResult = { access_token: string; user: User }
export type CreatedRoom = { room: Room; invitation_token: string }
export type RoomMessageList = ChatMessage[]
