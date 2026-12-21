// What the beta activity monitor says about this phone: the system, a short
// device description, and which app build is running. Kept apart from
// activity.ts so tests need no native modules.
import { Platform } from 'react-native';
import * as Updates from 'expo-updates';

export function activityPlatform(): 'ios' | 'android' | null {
  return Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : null;
}

/** "iPhone, iOS 26.1" · "Google Pixel 10 Pro, Android 16". Never a device name or id. */
export function describeDevice(): string | null {
  try {
    if (Platform.OS === 'ios') {
      const kind = (Platform as { isPad?: boolean }).isPad ? 'iPad' : 'iPhone';
      return `${kind}, iOS ${Platform.Version}`;
    }
    if (Platform.OS === 'android') {
      const c = (Platform.constants ?? {}) as { Brand?: string; Model?: string; Release?: string };
      const brand = String(c.Brand ?? '').trim();
      const model = String(c.Model ?? '').trim();
      const name = model.toLowerCase().startsWith(brand.toLowerCase()) ? model : `${brand} ${model}`.trim();
      return `${name || 'Android device'}, Android ${c.Release ?? Platform.Version}`.slice(0, 120);
    }
  } catch {
    // fall through
  }
  return null;
}

/**
 * The app version plus the date of the over-the-air update that is running,
 * so the admin page shows whether a phone has picked up the latest update.
 */
export function describeAppVersion(): string {
  const version = '1.0.0';
  try {
    const created = Updates.createdAt;
    if (created instanceof Date && !Number.isNaN(created.getTime())) {
      return `${version} (${created.toISOString().slice(0, 10)})`;
    }
  } catch {
    // Expo Go and dev builds have no update
  }
  return `${version} (dev)`;
}
