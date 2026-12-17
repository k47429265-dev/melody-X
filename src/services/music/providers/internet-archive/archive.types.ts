/**
 * Internet Archive Advanced Search & Item Metadata API types.
 * Docs: https://archive.org/developers/
 */

export interface ArchiveSearchDoc {
  identifier: string;
  title?: string | string[];
  creator?: string | string[];
  date?: string;
  year?: string | number;
  mediatype?: string;
  collection?: string | string[];
  description?: string | string[];
  subject?: string | string[];
  licenseurl?: string;
  rights?: string;
  downloads?: number;
  format?: string[];
  avg_rating?: number;
}

export interface ArchiveSearchResponse {
  responseHeader?: {
    status: number;
    QTime: number;
  };
  response?: {
    numFound: number;
    start: number;
    docs: ArchiveSearchDoc[];
  };
}

export interface ArchiveFileEntry {
  name: string;
  source?: string;
  format?: string;
  title?: string;
  creator?: string;
  album?: string;
  track?: string;
  length?: string;
  size?: string;
}

export interface ArchiveItemMetadataResponse {
  created?: number;
  d1?: string;
  dir?: string;
  metadata?: {
    identifier?: string;
    title?: string | string[];
    creator?: string | string[];
    date?: string;
    year?: string | number;
    description?: string | string[];
    subject?: string | string[];
    collection?: string | string[];
    licenseurl?: string;
    rights?: string;
    mediatype?: string;
  };
  files?: ArchiveFileEntry[];
}
