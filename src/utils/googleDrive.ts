import type { GoogleUser } from '../types';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file profile email';
const FOLDER_NAME = 'CloudCam';

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (resp: { access_token?: string; expires_in?: number; error?: string }) => void;
          }) => { requestAccessToken: (opts?: { prompt?: string }) => void };
        };
      };
    };
  }
}

export function loginWithGoogle(clientId: string): Promise<GoogleUser> {
  return new Promise((resolve, reject) => {
    if (!window.google?.accounts?.oauth2) {
      reject(new Error('Google Identity Services ยังโหลดไม่เสร็จ กรุณาลองใหม่'));
      return;
    }

    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: async (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error || 'ไม่สามารถเข้าสู่ระบบ Google ได้'));
          return;
        }
        try {
          const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${resp.access_token}` },
          });
          const profile = await userRes.json();
          resolve({
            name: profile.name || 'Google User',
            email: profile.email || '',
            picture: profile.picture,
            accessToken: resp.access_token,
            expiresAt: Date.now() + (resp.expires_in ?? 3600) * 1000,
          });
        } catch {
          resolve({
            name: 'Google User',
            email: '',
            accessToken: resp.access_token,
            expiresAt: Date.now() + (resp.expires_in ?? 3600) * 1000,
          });
        }
      },
    });

    client.requestAccessToken({ prompt: 'select_account' });
  });
}

async function getOrCreateCloudCamFolder(accessToken: string): Promise<string> {
  const q = encodeURIComponent(
    `name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
  );
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!searchRes.ok) {
    throw new Error(`Drive search failed (${searchRes.status})`);
  }
  const searchData = await searchRes.json();
  if (searchData.files && searchData.files.length > 0) {
    return searchData.files[0].id;
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  if (!createRes.ok) {
    throw new Error(`Create folder failed (${createRes.status})`);
  }
  const created = await createRes.json();
  return created.id;
}

export async function uploadPhotoToDrive(
  blob: Blob,
  fileName: string,
  user: GoogleUser
): Promise<string> {
  if (user.isDemo) {
    // Simulate cloud upload in Demo mode
    await new Promise((r) => setTimeout(r, 700));
    return `demo_${Date.now()}`;
  }

  if (Date.now() >= user.expiresAt) {
    throw new Error('Token หมดอายุ กรุณาเข้าสู่ระบบ Google ใหม่');
  }

  const folderId = await getOrCreateCloudCamFolder(user.accessToken);
  const metadata = {
    name: fileName,
    parents: [folderId],
  };

  const form = new FormData();
  form.append(
    'metadata',
    new Blob([JSON.stringify(metadata)], { type: 'application/json' })
  );
  form.append('file', blob, fileName);

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${user.accessToken}` },
      body: form,
    }
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Upload failed (${res.status}): ${errText}`);
  }

  const data = await res.json();
  return data.id;
}
