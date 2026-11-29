import React from 'react';

export const youtubeAudienceLabel = (value: boolean | null | undefined) => value === true ? "Yes, it's made for kids." : value === false ? "No, it's not made for kids." : 'Ask AI to select, or choose Yes / No.';

export default function YouTubeAudience({ value, onChange, disabled = false }: { value: boolean | null; onChange: (value: boolean | null) => void; disabled?: boolean }) {
  const group = React.useId();
  return <fieldset disabled={disabled} className="space-y-2 border border-line rounded-xl p-3">
    <legend className="text-sm font-medium px-1">YouTube audience · Made for kids?</legend>
    {[true, false].map(option => <label key={String(option)} className="flex items-center gap-2 text-sm cursor-pointer">
      <input type="radio" name={group} aria-label={youtubeAudienceLabel(option)} checked={value === option} onChange={() => onChange(option)} className="accent-orange-500" />
      {youtubeAudienceLabel(option)}
    </label>)}
    <p className="text-xs text-ink-3">{value == null ? 'Let AI choose based on the content, or pick an option yourself.' : 'This choice is applied on YouTube with the upload.'}</p>
    {value != null && <button type="button" className="text-xs text-accent" onClick={() => onChange(null)}>Reset · let AI select again</button>}
  </fieldset>;
}
