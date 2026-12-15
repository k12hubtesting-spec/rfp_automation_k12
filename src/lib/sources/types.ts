import type { RfpDocumentLink } from "@/db/schema";

export interface NormalizedSourceListing {
  source_key: string;
  external_id: string;
  title: string;
  rfp_number: string;
  agency: string;
  state: string;
  posted_date: string;
  due_date: string;
  status: string;
  description: string;
  detail_url: string;
  documents: RfpDocumentLink[];
  source_notice?: string;
  raw: Record<string, unknown>;
}

export interface SourceFetchContext {
  existingExternalIds: Set<string>;
  missingDetailExternalIds?: Set<string>;
  maxRequests: number;
  isFirstBackfill: boolean;
}

export interface SourceFetchResult {
  listings: NormalizedSourceListing[];
  requestCount: number;
  stoppedEarlyReason?: string;
}

export interface SourceAdapter {
  key: string;
  fetchListings(ctx: SourceFetchContext): Promise<SourceFetchResult>;
}
