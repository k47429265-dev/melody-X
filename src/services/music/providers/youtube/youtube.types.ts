export interface YouTubeThumbnail {
  url?: string;
  width?: number;
  height?: number;
}

export interface YouTubeSearchSnippet {
  publishedAt?: string;
  channelId?: string;
  title?: string;
  description?: string;
  channelTitle?: string;
  thumbnails?: {
    default?: YouTubeThumbnail;
    medium?: YouTubeThumbnail;
    high?: YouTubeThumbnail;
  };
}

export interface YouTubeSearchItem {
  id?: {
    kind?: string;
    videoId?: string;
    channelId?: string;
  };
  snippet?: YouTubeSearchSnippet;
}

export interface YouTubeSearchResponse {
  nextPageToken?: string;
  pageInfo?: {
    totalResults?: number;
    resultsPerPage?: number;
  };
  items?: YouTubeSearchItem[];
}

export interface YouTubeVideoItem {
  id?: string;
  snippet?: YouTubeSearchSnippet & {
    categoryId?: string;
    tags?: string[];
  };
  contentDetails?: {
    duration?: string;
    regionRestriction?: {
      allowed?: string[];
      blocked?: string[];
    };
  };
}

export interface YouTubeVideosResponse {
  items?: YouTubeVideoItem[];
}

export interface YouTubeChannelItem {
  id?: string;
  snippet?: {
    title?: string;
    description?: string;
    customUrl?: string;
    thumbnails?: {
      default?: YouTubeThumbnail;
      medium?: YouTubeThumbnail;
      high?: YouTubeThumbnail;
    };
  };
}

export interface YouTubeChannelsResponse {
  items?: YouTubeChannelItem[];
}
