export type DeveloperAssetType = 'build' | 'thumbnail';
export type DeveloperApplicationStatus = 'pending' | 'approved' | 'rejected';

export interface CreateSignedUploadInput {
  userId: string;
  userEmail?: string | null;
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

export interface DeveloperApplicationItem {
  id: string;
  userId: string;
  studioName: string;
  portfolioUrl: string | null;
  gameConcept: string;
  contactInfo: string;
  status: DeveloperApplicationStatus;
  adminNote: string | null;
  reviewedBy: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

export interface ApplyDeveloperInput {
  userId: string;
  userEmail?: string | null;
  studioName: string;
  portfolioUrl?: string;
  gameConcept: string;
  contactInfo: string;
}

export interface AdminDeveloperApplicationItem extends DeveloperApplicationItem {
  username: string | null;
  full_name: string | null;
  fullName: string | null;
  email: string | null;
  applicant: {
    id: string;
    username: string | null;
    fullName: string | null;
    email: string | null;
  };
}
