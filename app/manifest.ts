import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Date Organiser',
    short_name: 'Date Organiser',
    description: 'Make time for the things you love doing together.',
    start_url: '/',
    display: 'standalone',
    background_color: '#f8f3fb',
    theme_color: '#f8f3fb',
    lang: 'en-GB',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    ],
  };
}
