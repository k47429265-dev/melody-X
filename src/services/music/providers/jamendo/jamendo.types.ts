/**
 * Jamendo API v3.0 official payload shapes.
 * Docs: https://developer.jamendo.com/v3.0
 */

export interface JamendoHeaders {
  status: 'success' | 'failed';
  code: number;
  error_message: string;
  warnings?: string;
  results_count: number;
  next?: string;
}

export interface JamendoTrackRaw {
  id: string;
  name: string;
  duration: number;
  artist_id: string;
  artist_name: string;
  album_name?: string;
  album_id?: string;
  releasedate?: string;
  album_image?: string;
  image?: string;
  audio?: string;
  audiodownload?: string;
  audiodownload_allowed?: boolean;
  shareurl?: string;
  license_ccurl?: string;
  musicinfo?: {
    vocalinstrumental?: string;
    tags?: {
      genres?: string[];
      instruments?: string[];
      vartags?: string[];
    };
  };
}

export interface JamendoAlbumRaw {
  id: string;
  name: string;
  releasedate?: string;
  artist_id: string;
  artist_name: string;
  image?: string;
  zip_allowed?: boolean;
  shareurl?: string;
  tracks?: Array<{
    id: string;
    position?: string;
    name: string;
    duration: string | number;
    license_ccurl?: string;
    audio?: string;
    audiodownload_allowed?: boolean;
  }>;
}

export interface JamendoArtistRaw {
  id: string;
  name: string;
  website?: string;
  joindate?: string;
  image?: string;
  shareurl?: string;
  albums?: Array<{
    id: string;
    name: string;
    releasedate?: string;
    image?: string;
  }>;
}

export interface JamendoApiResponse<T> {
  headers: JamendoHeaders;
  results: T[];
}
