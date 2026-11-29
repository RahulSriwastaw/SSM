import React, { useId } from 'react';

// Brand-coloured marks so each connected account is recognisable at a glance.
const LABELS: Record<string, string> = { telegram: 'Telegram', youtube: 'YouTube', facebook: 'Facebook', instagram: 'Instagram', discord: 'Discord', linkedin: 'LinkedIn' };

export default function PlatformIcon({ platform, size = 28, className = '' }: { platform: string; size?: number; className?: string }) {
  const gradient = useId().replace(/:/g, '');
  const common = { width: size, height: size, viewBox: '0 0 32 32', role: 'img', 'aria-label': LABELS[platform] || platform, className: `shrink-0 ${className}` };
  switch (platform) {
    case 'youtube':
      return <svg {...common}><title>YouTube</title><rect x="1" y="6" width="30" height="20" rx="6" fill="#FF0000" /><path d="M13 11.5v9l8-4.5z" fill="#fff" /></svg>;
    case 'facebook':
      return <svg {...common}><title>Facebook</title><circle cx="16" cy="16" r="15" fill="#1877F2" /><path d="M17.6 26v-8.2h2.8l.4-3.3h-3.2v-2.1c0-.9.3-1.6 1.6-1.6h1.7V7.9c-.3 0-1.3-.1-2.5-.1-2.5 0-4.2 1.5-4.2 4.3v2.4h-2.8v3.3h2.8V26z" fill="#fff" /></svg>;
    case 'instagram':
      return <svg {...common}><title>Instagram</title><defs><radialGradient id={gradient} cx="0.3" cy="1.05" r="1.2"><stop offset="0" stopColor="#FED576" /><stop offset="0.3" stopColor="#F47133" /><stop offset="0.6" stopColor="#BC3081" /><stop offset="1" stopColor="#4C63D2" /></radialGradient></defs>
        <rect x="1" y="1" width="30" height="30" rx="8" fill={`url(#${gradient})`} /><rect x="7.5" y="7.5" width="17" height="17" rx="5" fill="none" stroke="#fff" strokeWidth="2.2" /><circle cx="16" cy="16" r="4.2" fill="none" stroke="#fff" strokeWidth="2.2" /><circle cx="21.2" cy="10.8" r="1.3" fill="#fff" /></svg>;
    case 'telegram':
      return <svg {...common}><title>Telegram</title><circle cx="16" cy="16" r="15" fill="#26A5E4" /><path d="M7.2 15.6l15.4-6c.7-.3 1.4.2 1.1 1.4l-2.6 12.3c-.2.9-.7 1.1-1.5.7l-4-2.9-1.9 1.9c-.2.2-.4.4-.9.4l.3-4.1 7.4-6.7c.3-.3-.1-.4-.5-.2l-9.2 5.8-3.9-1.2c-.9-.3-.9-.9.3-1.4z" fill="#fff" /></svg>;
    case 'discord':
      return <svg {...common}><title>Discord</title><rect x="1" y="1" width="30" height="30" rx="8" fill="#5865F2" /><path d="M22.6 10.3a15 15 0 0 0-3.7-1.2l-.5 1a14 14 0 0 0-4.8 0l-.5-1a15 15 0 0 0-3.7 1.2C7.1 13.8 6.5 17.3 6.8 20.7a15 15 0 0 0 4.6 2.3l1-1.6a9.6 9.6 0 0 1-1.5-.7l.4-.3a10.7 10.7 0 0 0 9.4 0l.4.3c-.5.3-1 .5-1.5.7l1 1.6a15 15 0 0 0 4.6-2.3c.4-3.9-.7-7.4-2.6-10.4zM13 18.6c-.9 0-1.7-.8-1.7-1.9s.7-1.9 1.7-1.9 1.7.9 1.7 1.9-.8 1.9-1.7 1.9zm6 0c-.9 0-1.7-.8-1.7-1.9s.7-1.9 1.7-1.9 1.7.9 1.7 1.9-.7 1.9-1.7 1.9z" fill="#fff" /></svg>;
    case 'linkedin':
      return <svg {...common}><title>LinkedIn</title><rect x="1" y="1" width="30" height="30" rx="6" fill="#0A66C2" /><rect x="7.5" y="12.5" width="3.6" height="11.5" fill="#fff" /><circle cx="9.3" cy="8.7" r="2.1" fill="#fff" /><path d="M14 12.5h3.4v1.6c.5-.9 1.7-1.9 3.6-1.9 3.7 0 4.4 2.4 4.4 5.6V24h-3.6v-5.5c0-1.3 0-3-1.8-3s-2.1 1.4-2.1 2.9V24H14z" fill="#fff" /></svg>;
    default:
      return <svg {...common}><title>{platform}</title><circle cx="16" cy="16" r="15" fill="#64748b" /></svg>;
  }
}
