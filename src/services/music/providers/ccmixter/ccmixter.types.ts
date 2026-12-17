export interface CcMixterFileFormatInfo {
  readonly ps?: string;
  readonly mime_type?: string;
  readonly format_name?: string;
  readonly sr?: string;
  readonly br?: string;
}

export interface CcMixterFileRaw {
  readonly file_id?: number | string;
  readonly file_name?: string;
  readonly download_url?: string;
  readonly file_format_info?: CcMixterFileFormatInfo;
}

export interface CcMixterUploadRaw {
  readonly upload_id?: number | string;
  readonly upload_name?: string;
  readonly user_name?: string;
  readonly user_real_name?: string;
  readonly upload_tags?: string;
  readonly file_page_url?: string;
  readonly artist_page_url?: string;
  readonly license_name?: string;
  readonly license_url?: string;
  readonly upload_date_format?: string;
  readonly files?: readonly CcMixterFileRaw[];
}
