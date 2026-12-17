export interface AudiusArtwork {
  '150x150'?: string;
  '480x480'?: string;
  '1000x1000'?: string;
}

export interface AudiusUserRaw {
  id: string;
  handle?: string;
  name?: string;
  bio?: string | null;
  location?: string | null;
  is_verified?: boolean;
  follower_count?: number;
  track_count?: number;
  profile_picture?: AudiusArtwork | null;
}

export interface AudiusTrackRaw {
  id: string;
  title?: string;
  description?: string | null;
  genre?: string | null;
  mood?: string | null;
  duration?: number | null;
  release_date?: string | null;
  permalink?: string | null;
  artwork?: AudiusArtwork | null;
  is_streamable?: boolean;
  is_stream_gated?: boolean;
  stream_conditions?: Record<string, unknown> | null;
  is_downloadable?: boolean;
  license?: string | null;
  play_count?: number;
  favorite_count?: number;
  user?: AudiusUserRaw | null;
}

export interface AudiusPlaylistRaw {
  id: string;
  playlist_name?: string;
  description?: string | null;
  is_album?: boolean;
  permalink?: string | null;
  artwork?: AudiusArtwork | null;
  track_count?: number;
  release_date?: string | null;
  user?: AudiusUserRaw | null;
}

export interface AudiusDataResponse<T> {
  data?: T;
}
