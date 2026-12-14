export type DeveloperAssetType = 'build' | 'thumbnail';

export interface CreateSignedUploadInput {
  userId: string;
  fileName: string;
  contentType?: string;
  fileSize?: number;
  gameSlug?: string;
  assetType?: DeveloperAssetType;
}

export interface SignedUploadResult {
  bucket: string;
  path: string;
  token: string;
  signedUrl: string;
  publicUrl: string;
  method: 'PUT';
  expiresIn: number;
}
