import { plainProfileAgents } from '../../../../shared/agentProfiles';
import { agentLabel } from '../../../../shared/agents';
import type { UsageLimitMode } from '../../../../shared/types/config';
import type { SettingsPersistence } from './useSettingsPersistence';
import { SettingRow } from './SettingRow';
import { SegmentedControl } from './SettingsControls';

const modes = [
  { id: 'ask', label: 'Ask' }, { id: 'auto', label: 'Auto' }, { id: 'off', label: 'Off' },
] as const;

const agents = plainProfileAgents();
const directions = [
  { id: 'both', label: 'Both ways', order: agents },
  ...agents.map(agent => ({ id: agent, label: `To ${agentLabel(agent)}`, order: [agent] })),
];

export function UsageLimitSettings({ persistence }: { persistence: Pick<SettingsPersistence, 'config' | 'saveConfig' | 'saveStates'> }) {
  const config = persistence.config!;
  const order = config.usageLimitFallbacks ?? agents;
  return <>
    <SettingRow settingId="usage-limit-mode" label="When a Session hits a usage limit"
      description="Share the transcript with a signed-in agent in a new chat. Ask requires Approvals. Auto still asks about unconfirmed notices. WSL Sessions are excluded."
      saveState={persistence.saveStates['usage-limit-mode']}>
      <SegmentedControl<UsageLimitMode> label="Switch at usage limit" columns={3} options={modes} value={config.usageLimitMode ?? 'ask'}
        onChange={usageLimitMode => void persistence.saveConfig('usage-limit-mode', { usageLimitMode })} />
    </SettingRow>
    <SettingRow settingId="usage-limit-fallbacks" label="Fallback agents"
      description="Choose who can take over. Pane skips agents at their limit and moves terminal leads to chat first."
      saveState={persistence.saveStates['usage-limit-fallbacks']}>
      <SegmentedControl label="Fallback agents" columns={3} options={directions} value={order.length === 1 ? order[0] : 'both'}
        onChange={id => void persistence.saveConfig('usage-limit-fallbacks', { usageLimitFallbacks: directions.find(option => option.id === id)?.order })} />
    </SettingRow>
    <SettingRow settingId="usage-limit-return" label="Switch back after reset"
      description="Return to the original profile when its reset time is known. The new chat gets the fallback agent’s transcript."
      saveState={persistence.saveStates['usage-limit-return']}>
      <SegmentedControl<UsageLimitMode> label="Switch back after reset" columns={3} options={modes} value={config.usageLimitReturn ?? 'ask'}
        onChange={usageLimitReturn => void persistence.saveConfig('usage-limit-return', { usageLimitReturn })} />
    </SettingRow>
  </>;
}
