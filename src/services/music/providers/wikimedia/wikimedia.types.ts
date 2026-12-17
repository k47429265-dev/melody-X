export interface WikimediaExtMetadataField {
  value?: string;
  source?: string;
}

export interface WikimediaImageInfoRaw {
  url?: string;
  descriptionurl?: string;
  mime?: string;
  size?: number;
  duration?: number;
  extmetadata?: Record<string, WikimediaExtMetadataField | undefined>;
}

export interface WikimediaPageRaw {
  pageid?: number;
  title?: string;
  imageinfo?: WikimediaImageInfoRaw[];
}

export interface WikimediaQueryResponse {
  continue?: {
    gsroffset?: number;
  };
  query?: {
    searchinfo?: {
      totalhits?: number;
    };
    pages?: Record<string, WikimediaPageRaw>;
  };
}
