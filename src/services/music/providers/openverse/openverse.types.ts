export interface OpenverseTagRaw {
  name?: string;
}

export interface OpenverseAudioRaw {
  id: string;
  title?: string;
  creator?: string | null;
  creator_url?: string | null;
  url?: string | null;
  foreign_landing_url?: string | null;
  thumbnail?: string | null;
  waveform?: string | null;
  duration?: number | null; // milliseconds in Openverse API
  bit_rate?: number | null;
  sample_rate?: number | null;
  filetype?: string | null;
  license?: string | null;
  license_version?: string | null;
  license_url?: string | null;
  attribution?: string | null;
  provider?: string | null;
  source?: string | null;
  category?: string | null;
  genres?: string[] | null;
  tags?: OpenverseTagRaw[] | null;
  audio_set?: {
    title?: string | null;
    foreign_landing_url?: string | null;
    creator?: string | null;
    thumbnail?: string | null;
  } | null;
}

export interface OpenverseSearchResponse {
  result_count?: number;
  page_count?: number;
  page_size?: number;
  page?: number;
  results?: OpenverseAudioRaw[];
}

export interface OpenverseTokenResponse {
  access_token?: string;
  expires_in?: number;
  token_type?: string;
}
