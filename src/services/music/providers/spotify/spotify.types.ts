export interface SpotifyImageRaw {
  url: string;
  height?: number | null;
  width?: number | null;
}

export interface SpotifyArtistMiniRaw {
  id: string;
  name: string;
  uri?: string;
  external_urls?: { spotify?: string };
}

export interface SpotifyAlbumMiniRaw {
  id: string;
  name: string;
  album_type?: string;
  release_date?: string;
  total_tracks?: number;
  images?: SpotifyImageRaw[];
  artists?: SpotifyArtistMiniRaw[];
  uri?: string;
  external_urls?: { spotify?: string };
}

export interface SpotifyTrackRaw {
  id: string;
  name: string;
  uri?: string;
  duration_ms?: number;
  explicit?: boolean;
  popularity?: number;
  track_number?: number;
  disc_number?: number;
  is_playable?: boolean;
  preview_url?: string | null;
  external_ids?: { isrc?: string };
  external_urls?: { spotify?: string };
  artists?: SpotifyArtistMiniRaw[];
  album?: SpotifyAlbumMiniRaw;
}

export interface SpotifyAlbumFullRaw extends SpotifyAlbumMiniRaw {
  genres?: string[];
  label?: string;
  tracks?: {
    items?: SpotifyTrackRaw[];
    total?: number;
  };
}

export interface SpotifyArtistFullRaw extends SpotifyArtistMiniRaw {
  genres?: string[];
  images?: SpotifyImageRaw[];
  followers?: { total?: number };
  popularity?: number;
}

export interface SpotifyPaging<T> {
  items?: T[];
  total?: number;
  limit?: number;
  offset?: number;
  next?: string | null;
}

export interface SpotifySearchResponse {
  tracks?: SpotifyPaging<SpotifyTrackRaw>;
  albums?: SpotifyPaging<SpotifyAlbumMiniRaw>;
  artists?: SpotifyPaging<SpotifyArtistFullRaw>;
}

export interface SpotifyTokenResponse {
  access_token: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
}

export interface SpotifyAudioFeaturesRaw {
  id: string;
  tempo?: number;
  energy?: number;
  danceability?: number;
  valence?: number;
  acousticness?: number;
  instrumentalness?: number;
  liveness?: number;
  speechiness?: number;
  loudness?: number;
  key?: number;
  mode?: number;
  time_signature?: number;
  duration_ms?: number;
}

export interface SpotifyAudioFeaturesResult {
  readonly available: boolean;
  readonly trackId: string;
  readonly features: {
    readonly tempo: number | null;
    readonly energy: number | null;
    readonly danceability: number | null;
    readonly valence: number | null;
    readonly acousticness: number | null;
    readonly instrumentalness: number | null;
    readonly liveness: number | null;
    readonly speechiness: number | null;
    readonly loudness: number | null;
    readonly key: number | null;
    readonly mode: number | null;
    readonly timeSignature: number | null;
  } | null;
  readonly reason?: string;
}

export interface SpotifyPlaylistSummaryRaw {
  id: string;
  name: string;
  description?: string | null;
  public?: boolean | null;
  collaborative?: boolean;
  images?: SpotifyImageRaw[] | null;
  owner?: { id?: string; display_name?: string | null };
  tracks?: { total?: number };
  items?: { total?: number };
  uri?: string;
  external_urls?: { spotify?: string };
}

export interface SpotifyPlaylistTrackItemRaw {
  track?: SpotifyTrackRaw | null;
  item?: SpotifyTrackRaw | null;
}

export interface SpotifyPlaylistFullRaw extends SpotifyPlaylistSummaryRaw {
  tracks?: {
    total?: number;
    items?: SpotifyPlaylistTrackItemRaw[];
  };
}

export interface SpotifyUserProfileRaw {
  id: string;
  display_name?: string | null;
  email?: string | null;
  product?: string | null;
  country?: string | null;
}
