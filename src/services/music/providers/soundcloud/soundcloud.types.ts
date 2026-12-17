export interface SoundCloudTokenResponse {
  access_token: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
}

export interface SoundCloudUserRaw {
  id: number | string;
  urn?: string;
  username?: string;
  full_name?: string;
  avatar_url?: string | null;
  description?: string | null;
  permalink_url?: string | null;
  country?: string | null;
  city?: string | null;
}

export interface SoundCloudTrackRaw {
  id: number | string;
  urn?: string;
  title?: string;
  duration?: number; // milliseconds in SoundCloud API
  genre?: string | null;
  created_at?: string | null;
  artwork_url?: string | null;
  permalink_url?: string | null;
  access?: 'playable' | 'preview' | 'blocked' | string;
  streamable?: boolean;
  license?: string | null;
  user?: SoundCloudUserRaw;
}

export interface SoundCloudCollectionResponse<T> {
  collection?: T[];
  next_href?: string | null;
}
