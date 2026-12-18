export type User = { id: number; email: string; display_name: string }
export type Participant = { id: number; display_name: string; role: 'host' | 'guest'; online: boolean }
export type Movie = { id: string; title: string; file_name: string; content_type: string; size_bytes: number; duration_seconds: number | null; thumbnail_data: string | null }
export type Playback = { position: number; paused: boolean; rate: number; sequence: number; updated_at: string; movie_id: string | null }
export type Room = { id: string; name: string; status: string; host_user_id: number; last_activity_at: string; participants: Participant[]; movie: Movie | null; playback: Playback }
export type ChatMessage = { id: number | string; user_id: number; sender_name: string; body: string; created_at: string; delivery?: string }
