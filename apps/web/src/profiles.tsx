// The choice of market profile in the top bar. Choosing one changes the vocabulary and the data of the pages, and nothing in the platform.
import { chooseProfile, PROFILES, useProfile } from './profiles.ts';

export function ProfilePicker() {
  const now = useProfile();
  return <label className="view-as">Profile<select value={now.id} onChange={e => chooseProfile(e.target.value)}>{PROFILES.map(p => <option key={p.id} value={p.id}>{p.company}</option>)}</select></label>;
}
