export interface ITunesResultItemRaw {
  readonly wrapperType?: string;
  readonly kind?: string;
  readonly artistId?: number;
  readonly collectionId?: number;
  readonly trackId?: number;
  readonly artistName?: string;
  readonly collectionName?: string;
  readonly trackName?: string;
  readonly artistViewUrl?: string;
  readonly artistLinkUrl?: string;
  readonly collectionViewUrl?: string;
  readonly trackViewUrl?: string;
  readonly previewUrl?: string;
  readonly artworkUrl30?: string;
  readonly artworkUrl60?: string;
  readonly artworkUrl100?: string;
  readonly releaseDate?: string;
  readonly trackTimeMillis?: number;
  readonly trackCount?: number;
  readonly trackExplicitness?: string;
  readonly primaryGenreName?: string;
  readonly isStreamable?: boolean;
}

export interface ITunesSearchResponse {
  readonly resultCount?: number;
  readonly results?: readonly ITunesResultItemRaw[];
}
