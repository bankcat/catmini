export interface LightingSettings {
  ev: number;         // -2.0 to +2.0, default +0.3
  highlights: number; // -2.0 to +2.0, default -1.0
  shadows: number;    // -2.0 to +2.0, default +1.0
}

export const DEFAULT_LIGHTING: LightingSettings = {
  ev: 0.3,
  highlights: -1.0,
  shadows: 1.0,
};

export type PhotoStatus = 'pending' | 'uploading' | 'uploaded' | 'failed';
export type VideoQuality = '1080p' | '4k';
export type MediaType = 'photo' | 'video';

export interface LocalPhoto {
  id: string;
  blob: Blob;
  thumbnailUrl?: string; // transient object URL in memory
  fileName: string;
  createdAt: number;
  uploadedAt?: number;
  status: PhotoStatus;
  mediaType?: MediaType;
  driveFileId?: string;
  error?: string;
  lighting: LightingSettings;
}

export interface GoogleUser {
  name: string;
  email: string;
  picture?: string;
  accessToken: string;
  expiresAt: number;
  isDemo?: boolean;
}
