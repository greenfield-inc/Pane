import { DEFAULT_MORNING_MINUTES } from '../../../../../shared/utils/sessionWhen';
import type { CustomCommandResume } from '../../../../../shared/types/customCommandResume';
import { useEffect, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { Button } from '../../ui/Button';
import { Input } from '../../ui/Input';
import { SettingsSection } from '../../ui/SettingsSection';
import { SettingRow, SettingsPage } from '../SettingRow';
import { DefaultPermissions, ImmediateToggle, SegmentedControl } from '../SettingsControls';
import type { SettingsPersistence } from '../useSettingsPersistence';
import { API } from '../../../utils/api';
import { isChatTabsEnabled, isProfilesEnabled } from '../../../stores/configStore';
import { UsageLimitSettings } from '../UsageLimitSettings';
import { ChatTabKeys } from '../ChatTabKeys';
import { DEFAULT_PANE_CHAT_AGENT, PANE_CHAT_AGENT_LABELS, type PaneChatAgent } from '../../../../../shared/types/paneChat';
import { sessionDefaultCommand } from '../../../../../shared/newSession/sessionResume';
import { SessionLaunchFields } from '../../SessionLaunchFields';
import { DEFAULT_SESSION_PROFILE } from '../../../../../shared/types/sessionProfile';
import { visibleAgentPresets } from '../../../utils/agentPresets';
import { SessionImportSettingsRow } from '../../sessionImport/SessionImportSettingsRow';

const paneChatAgentOptions = visibleAgentPresets().map(({ id }) => ({ id, label: PANE_CHAT_AGENT_LABELS[id] }));

type McpToolsetChoice = 'core' | 'all';
const mcpToolsetOptions: { id: McpToolsetChoice; label: string }[] = [
  { id: 'core', label: 'Core' },
  { id: 'all', label: 'All' },
];

interface AIAgentsSettingsProps {
  persistence: SettingsPersistence;
  onDirtyChange: (dirty: boolean) => void;
}
export function AIAgentsSettings({ persistence, onDirtyChange }: AIAgentsSettingsProps) {
  const config = persistence.config!;
  const remote = config.remoteDaemon?.client.mode === 'remote';
  const telemetryLabel = remote ? 'Save Agent Farm telemetry' : 'Save Agent Farm telemetry on this computer';
  const [claudePath, setClaudePath] = useState(config.claudeExecutablePath ?? '');
  const [resumeDraft, setResumeDraft] = useState<CustomCommandResume | null>();
  // The agent whose launch command the Session defaults fields edit (#2023), starting on the default agent.
  const [sessionAgent, setSessionAgent] = useState<PaneChatAgent>(config.defaultOrchestratorAgent ?? DEFAULT_PANE_CHAT_AGENT);
  const [sessionCommand, setSessionCommand] = useState(sessionDefaultCommand(config, sessionAgent));
  const savedSessionCommand = sessionDefaultCommand(config, sessionAgent);
  const sessionResume = resumeDraft === undefined ? config.defaultSessionResume ?? null : resumeDraft;
  const savedResumeKey = JSON.stringify(config.defaultSessionResume ?? null);
  const claudeDirty = claudePath.trim() !== (config.claudeExecutablePath ?? '');
  const commandDirty = JSON.stringify(sessionResume) !== savedResumeKey || sessionCommand !== savedSessionCommand;
  const dirty = claudeDirty || commandDirty;

  // Saving behavior returns a fresh config object even when the resume settings are unchanged.
  useEffect(() => setResumeDraft(undefined), [savedResumeKey]);
  useEffect(() => setSessionCommand(savedSessionCommand), [savedSessionCommand, sessionAgent]);

  useEffect(() => setClaudePath(config.claudeExecutablePath ?? ''), [config.claudeExecutablePath]);
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  // With Chat tabs off, a key saved earlier still sits on this machine: it stays removable.
  const chatTabsOn = isChatTabsEnabled(config);
  const [keySavedWhileOff, setKeySavedWhileOff] = useState(false);
  useEffect(() => {
    if (chatTabsOn) return;
    // A host without chat tabs (an older one, a test double) has no key to remove.
    const keys = window.electronAPI.chatTab?.keys;
    if (!keys) return;
    void keys().then((status) => setKeySavedWhileOff(Object.values(status).some(Boolean)), () => undefined);
  }, [chatTabsOn]);

  return (
    <SettingsPage title="AI & Agents" description="Defaults for Sessions and coding-agent integrations.">
      <SettingsSection title="Agent defaults">
        <SettingRow
          settingId="chat-tabs"
          label="Chat tabs"
          description="Open agents as chats: the + menu offers chat tabs, and new Sessions open their agent as a chat. Chats run the agents installed on this machine, under their own sign-in, with no terminal. Settings › Agents lists them. Turning it off keeps open chat tabs."
          saveState={persistence.saveStates['chat-tabs']}
        >
          <ImmediateToggle
            label="Chat tabs"
            value={chatTabsOn}
            onSave={(value) => persistence.saveConfig('chat-tabs', { chatTabsEnabled: value })}
          />
        </SettingRow>
        <SettingRow
          settingId="chat-prompt-suggestions"
          label="Suggest next prompt"
          description="After a reply, show a follow-up in the empty chat box; Tab fills it in without sending. Predictions may use an extra request. Turning this off hides hints immediately and stops generation on the next agent launch."
          saveState={persistence.saveStates['chat-prompt-suggestions']}
        >
          <ImmediateToggle
            label="Suggest next prompt"
            value={config.chatPromptSuggestions !== false}
            onSave={(value) => persistence.saveConfig('chat-prompt-suggestions', { chatPromptSuggestions: value })}
          />
        </SettingRow>
        {(chatTabsOn || keySavedWhileOff) && <SettingRow settingId="chat-tab-keys" label="Chat tab sign-in" description={chatTabsOn ? 'Chat tabs use each agent\'s own sign-in on this machine; Pane never sees or copies it. Sign in by running the agent in a terminal tab, or save an API key here.' : 'Chat tabs are off, and a key saved for them is still on this machine. Remove it here, or turn Chat tabs back on to change it.'} saveState={persistence.saveStates['chat-tab-keys']} details={<ChatTabKeys removeOnly={!chatTabsOn} onRemovedAll={() => setKeySavedWhileOff(false)} />}>
          {null}
        </SettingRow>}

        <SettingRow
          settingId="default-pane-chat-agent"
          label="Default Sessions agent"
          description="Choose the agent a new Session starts. It opens as a chat when Chat tabs are on, and in a terminal otherwise."
          saveState={persistence.saveStates['default-pane-chat-agent']}
        >
          {/* The legacy accessible name remains stable for existing shortcuts and fixtures. */}
          <SegmentedControl<PaneChatAgent>
            label="Default Pane Chat agent"
            value={config.defaultOrchestratorAgent ?? DEFAULT_PANE_CHAT_AGENT}
            options={paneChatAgentOptions}
            onChange={(value) => void persistence.saveConfig('default-pane-chat-agent', { defaultOrchestratorAgent: value })}
          />
        </SettingRow>
        <SettingRow
          settingId="mcp-registration"
          label="Register Pane tools with Claude Code, Codex, and Cursor"
          description="Adds a pane MCP server to your user-level Claude Code, Codex, and Cursor configs, so agents in every repository can list, create, and drive Panes. The same setting installs an on-demand user skill for all three clients. Turning this off removes Pane-managed entries and skills."
          saveState={persistence.saveStates['mcp-registration']}
        >
          <ImmediateToggle
            label="Register Pane tools with Claude Code, Codex, and Cursor"
            value={config.agentContext?.registerMcp !== false}
            onSave={(value) => persistence.saveConfig('mcp-registration', { agentContext: { registerMcp: value } })}
          />
        </SettingRow>
        <SettingRow
          settingId="mcp-toolsets"
          label="Pane tools to register"
          description="Core covers the common jobs: start an agent on a task, check on it, send it a follow-up, git status, docs, links, and loops. All adds every Pane command, which can make smaller models pick tools less accurately."
          saveState={persistence.saveStates['mcp-toolsets']}
        >
          <SegmentedControl<McpToolsetChoice>
            label="Pane tools to register"
            value={config.agentContext?.mcpToolsets?.includes('all') ? 'all' : 'core'}
            options={mcpToolsetOptions}
            onChange={(value) => void persistence.saveConfig('mcp-toolsets', { agentContext: { mcpToolsets: [value] } })}
          />
        </SettingRow>
        <SettingRow
          settingId="answer-prompts-from-pane"
          label="Answer prompts from Pane"
          description="Claude tabs Pane starts also ask their permission and plan prompts in Notify and on your phone, through hooks Pane adds to each launch. The terminal still asks; the first answer wins. Turning it off takes effect at once; tabs started while it was off pick it up when they restart."
          saveState={persistence.saveStates['answer-prompts-from-pane']}
        >
          <ImmediateToggle
            label="Answer prompts from Pane"
            value={config.answerPromptsFromPane !== false}
            onSave={(value) => persistence.saveConfig('answer-prompts-from-pane', { answerPromptsFromPane: value })}
          />
        </SettingRow>
        {isProfilesEnabled(config) && chatTabsOn && <UsageLimitSettings persistence={persistence} />}
        {/* Profiles off (T-63): Agent Farm's own telemetry setting decides, as before, so there is no switch. */}
        {isProfilesEnabled(config) && <SettingRow
          settingId="agent-farm-telemetry"
          label={telemetryLabel}
          description="Agent Farm, which runs agent profiles for Pane, can record each agent it starts: the agent's own traces, logs and metrics, with its profile, model, folder, branch, username and hostname. They stay as local files, in Pane's agent-farm/telemetry folder unless a repository's own Agent Farm settings name another folder, and are never sent anywhere. Conversation text is recorded only if Agent Farm's capture_content setting is on. Off by default, and off means off even in a repository whose settings turn it on. Each computer keeps its own setting; agents started after a change follow it. An AGENT_FARM_TELEMETRY variable in your shell or a project's environment overrides this switch: remove it there to let this switch decide."
          saveState={persistence.saveStates['agent-farm-telemetry']}
        >
          <ImmediateToggle
            label={telemetryLabel}
            value={config.agentFarmTelemetry === true}
            onSave={(value) => persistence.saveConfig('agent-farm-telemetry', { agentFarmTelemetry: value })}
          />
        </SettingRow>}
        <SettingRow
          settingId="agent-skill"
          label="Install Pane skill for agents"
          description="Adds a Pane-managed skill to your home skill folders (~/.claude/skills and ~/.agents/skills) so agents in Pane terminals know how to use RunPane. Pane never touches skills it did not create; turning this off removes its skill."
          saveState={persistence.saveStates['agent-skill']}
        >
          <ImmediateToggle
            label="Install Pane skill for agents"
            value={config.agentContext?.homeSkill !== false}
            onSave={(value) => persistence.saveConfig('agent-skill', { agentContext: { homeSkill: value } })}
          />
        </SettingRow>
        <SettingRow
          settingId="agent-context"
          label="Publish Pane instructions to AGENTS.md"
          description="Edits repository files: adds Pane instructions to AGENTS.md and, with experimental Notes on, exports scoped Notes to AGENTS.md and CLAUDE.md in their workspaces. These edits can appear in Git changes. Off by default; turning it off removes Pane's managed sections. With experimental Notes on, Notes remain available through native Pane terminals."
          saveState={persistence.saveStates['agent-context']}
        >
          <ImmediateToggle
            label="Publish Pane instructions to AGENTS.md"
            value={config.agentContext?.managedAgentsMd === true}
            onSave={(value) => persistence.saveConfig('agent-context', { agentContext: { managedAgentsMd: value } })}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Your other agent tools">
        <SessionImportSettingsRow />
      </SettingsSection>

      <SettingsSection title="Session defaults">
        <SettingRow
          settingId="session-defaults"
          label="Launch command and behavior"
          description="Used for new Sessions, per agent: pick the agent to view and change its own launch command. With Profiles on, a command that runs an Agent Farm profile is skipped when you pick an agent; pick the profile instead. Existing Sessions keep their saved settings. Pane runs the agent with its permission prompts off."
          saveState={persistence.saveStates['session-defaults']}
          align="start"
        >
          <div className="w-full space-y-3 sm:max-w-xl">
            <SegmentedControl<PaneChatAgent>
              label="Agent whose launch command this is"
              value={sessionAgent}
              options={paneChatAgentOptions}
              onChange={setSessionAgent}
            />
            <SessionLaunchFields
              resume={sessionResume}
              onResumeChange={setResumeDraft}
              command={sessionCommand}
              customCommands={config.customCommands}
              onCommandChange={setSessionCommand}
              profile={config.defaultSessionProfile ?? DEFAULT_SESSION_PROFILE}
              instructionMode={config.defaultSessionInstructionMode ?? 'standard'}
              onProfileChange={({ profile, instructionMode }) => persistence.saveConfig('session-defaults', {
                defaultSessionProfile: profile,
                defaultSessionInstructionMode: instructionMode,
              })}
            />
            <div className="flex justify-end">
              <Button type="button" size="sm" disabled={!commandDirty} onClick={() => {
                // An emptied command clears the default the field showed: that agent's own, or a wrapper
                // saved for every agent. The other agents' own defaults stay (#2023).
                const commands = { ...config.defaultSessionCommands };
                const clearsWrapper = !sessionCommand && commands[sessionAgent] === undefined && !!config.defaultSessionCommand;
                if (!sessionCommand) delete commands[sessionAgent];
                else if (sessionCommand !== savedSessionCommand) commands[sessionAgent] = sessionCommand;
                void persistence.saveConfig('session-defaults', {
                  ...(clearsWrapper && { defaultSessionCommand: '' }), defaultSessionCommands: commands, defaultSessionResume: sessionResume,
                });
              }}>Apply launch command</Button>
            </div>
          </div>
        </SettingRow>
        <SettingRow
          settingId="snooze-morning"
          label="Morning time"
          description="When a snoozed Session or a one-time trigger lands if you type a day without a time (tomorrow, fri, in 2 days)."
          saveState={persistence.saveStates['snooze-morning']}
        >
          <Input
            type="time"
            aria-label="Morning time"
            value={minutesToTime(config.snoozeMorningMinutes ?? DEFAULT_MORNING_MINUTES)}
            onChange={event => {
              const minutes = timeToMinutes(event.target.value);
              if (minutes !== null) void persistence.saveConfig('snooze-morning', { snoozeMorningMinutes: minutes });
            }}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Claude CLI">
        <SettingRow
          settingId="claude-permissions"
          label="Claude permissions"
          description="For built-in Claude terminal tabs. Bypass skips permission checks. Auto lets Claude Code assess each action. Approve asks for permission."
          saveState={persistence.saveStates['claude-permissions']}
        >
          <DefaultPermissions
            value={config.defaultPermissionMode ?? 'ignore'}
            onChange={defaultPermissionMode => void persistence.saveConfig('claude-permissions', { defaultPermissionMode })}
          />
        </SettingRow>
        <SettingRow
          settingId="claude-executable"
          label="Custom Claude executable"
          description={remote ? 'Enter the path on the host. Leave empty to use claude from its PATH.' : 'Leave empty to use the claude command from PATH.'}
          saveState={persistence.saveStates['claude-executable']}
          align="start"
        >
          <div className="w-full space-y-2 sm:w-96">
            <div className="flex gap-2">
              <Input
                aria-label="Claude executable path"
                value={claudePath}
                onChange={(event) => setClaudePath(event.target.value)}
                placeholder="/usr/local/bin/claude"
                fullWidth
              />
              {!remote && <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<FolderOpen className="h-4 w-4" />}
                onClick={async () => {
                  const result = await API.dialog.openFile({
                    title: 'Select Claude Executable',
                    buttonLabel: 'Select',
                    properties: ['openFile'],
                    filters: [{ name: 'Executables', extensions: ['*'] }],
                  });
                  if (result.success && result.data) setClaudePath(result.data);
                }}
              >
                Browse
              </Button>}
            </div>
            <div className="flex justify-end">
              <Button type="button" size="sm" disabled={!claudeDirty} onClick={() => void persistence.saveConfig('claude-executable', { claudeExecutablePath: claudePath.trim() })}>Apply Claude path</Button>
            </div>
          </div>
        </SettingRow>
      </SettingsSection>
    </SettingsPage>
  );
}

/** "09:00" for 540: the time input's value. */
function minutesToTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function timeToMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}
