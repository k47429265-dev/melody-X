export interface JioSaavnMediaVariant {
  quality?: string;
  url?: string;
  link?: string;
}

export interface JioSaavnArtistMini {
  id?: string;
  name?: string;
  role?: string;
  image?: JioSaavnMediaVariant[] | string;
  url?: string;
  type?: string;
}

export interface JioSaavnSongRaw {
  id: string;
  name?: string;
  title?: string;
  type?: string;
  year?: string | number | null;
  releaseDate?: string | null;
  duration?: number | string | null;
  label?: string | null;
  explicitContent?: boolean | number | string;
  playCount?: number | null;
  language?: string | null;
  hasLyrics?: boolean;
  url?: string | null;
  copyright?: string | null;
  album?: {
    id?: string | null;
    name?: string | null;
    url?: string | null;
  } | string | null;
  artists?: {
    primary?: JioSaavnArtistMini[];
    featured?: JioSaavnArtistMini[];
    all?: JioSaavnArtistMini[];
  };
  primaryArtists?: string | JioSaavnArtistMini[];
  primaryArtistsId?: string;
  image?: JioSaavnMediaVariant[] | string | null;
  downloadUrl?: JioSaavnMediaVariant[] | null;
}

export interface JioSaavnAlbumRaw {
  id: string;
  name?: string;
  title?: string;
  description?: string | null;
  year?: string | number | null;
  type?: string;
  playCount?: number | null;
  language?: string | null;
  explicitContent?: boolean | number | string;
  url?: string | null;
  songCount?: number | string | null;
  artists?: {
    primary?: JioSaavnArtistMini[];
    featured?: JioSaavnArtistMini[];
    all?: JioSaavnArtistMini[];
  };
  primaryArtists?: string | JioSaavnArtistMini[];
  image?: JioSaavnMediaVariant[] | string | null;
  songs?: JioSaavnSongRaw[];
}

export interface JioSaavnArtistRaw {
  id: string;
  name?: string;
  url?: string | null;
  type?: string;
  role?: string;
  bio?: string | Array<{ text?: string | null; title?: string | null }> | null;
  followerCount?: number | string | null;
  isVerified?: boolean;
  dominantLanguage?: string | null;
  dominantType?: string | null;
  image?: JioSaavnMediaVariant[] | string | null;
  topAlbums?: JioSaavnAlbumRaw[];
}

export interface JioSaavnSearchPayload<T> {
  total?: number;
  start?: number;
  results?: T[];
}

export interface JioSaavnApiEnvelope<T> {
  success?: boolean;
  status?: string;
  message?: string;
  data?: T;
}
