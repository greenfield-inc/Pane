import {
  CreatePanelRequest,
  PanelEventType,
  SessionPanelLayout,
  ToolPanel,
} from '../../../shared/types/panels';
import type { PanelCreateOptions } from '../types/panelComponents';
import { JsonValue } from '../../../shared/validation/boundaryDecoder';

let hostGeneration = 0;

/** The host's answer, or its error thrown; `fallback` is the message when the host gave none. */
function dataOf<T>(response: { success: boolean; data?: T; error?: string }, fallback: string): T | undefined {
  if (!response.success) throw new Error(response.error || fallback);
  return response.data;
}

/** The same for an answer that must carry data. */
function requiredDataOf<T>(response: { success: boolean; data?: T; error?: string }, fallback: string): T {
  const data = dataOf(response, fallback);
  if (!data) throw new Error(response.error || fallback);
  return data;
}

/** The menu choice distinguishes a saved name even when it matches a built-in preset exactly. */
export function toolPanelRequest(sessionId: string, type: ToolPanel['type'], options?: PanelCreateOptions): CreatePanelRequest {
  const saved = options?.savedCommand;
  const initialCommand = saved?.command ?? options?.initialCommand;
  const request: CreatePanelRequest = { sessionId, type, title: saved?.name ?? options?.title, initialState: options?.initialState };
  if (type === 'terminal' && initialCommand) {
    const customState = { initialCommand, ...(saved?.resume !== undefined && { customResume: saved.resume }) };
    request.initialState = { customState };
    if (saved) request.metadata = { autoTitle: false };
  }
  return request;
}

export const panelApi = {
  /** Called synchronously when the window switches to another host, before any of its reads. */
  invalidateHostLoads(): void {
    hostGeneration += 1;
  },

  /** Work started under an older value belongs to a host this window has switched away from. */
  hostGeneration(): number {
    return hostGeneration;
  },

  async createPanel(request: CreatePanelRequest): Promise<ToolPanel> {
    const response = await window.electronAPI.panels.createPanel(
      request.sessionId,
      request.type,
      request.title || '',
      request.initialState,
      request.metadata
    );
    return requiredDataOf(response, 'Failed to create panel');
  },

  /** The host shows a worktree HTML file in the tab already showing it, or a new browser tab; a file URL is a host-made grant. */
  async openHtmlFile(sessionId: string, filePath: string): Promise<ToolPanel> {
    return requiredDataOf(await window.electronAPI.invoke('panels:open-html-file', { sessionId, filePath }), 'Failed to open the HTML file');
  },

  async deletePanel(panelId: string): Promise<void> {
    dataOf(await window.electronAPI.panels.deletePanel(panelId), 'Failed to delete panel');
  },

  async updatePanel(panelId: string, updates: Partial<ToolPanel>): Promise<void> {
    // If only updating title, use renamePanel for backward compatibility
    if (Object.keys(updates).length === 1 && updates.title !== undefined) {
      dataOf(await window.electronAPI.panels.renamePanel(panelId, updates.title || ''), 'Failed to update panel');
    } else {
      // Use the full update handler for state and other updates
      dataOf(await window.electronAPI.invoke('panels:update', panelId, updates), 'Failed to update panel');
    }
  },

  async loadPanelsForSession(sessionId: string): Promise<ToolPanel[]> {
    for (;;) {
      const generation = hostGeneration;
      const response = await window.electronAPI.panels.getSessionPanels(sessionId);
      // Existing callers apply this list to the store immediately. Never let
      // an outgoing host's delayed response repopulate it after a switch.
      if (generation !== hostGeneration) continue;
      return requiredDataOf(response, 'Failed to load panels');
    }
  },

  async getActivePanel(sessionId: string): Promise<ToolPanel | null> {
    const panels = await this.loadPanelsForSession(sessionId);
    return panels.find(panel => panel.state.isActive) || null;
  },

  async setActivePanel(sessionId: string, panelId: string): Promise<void> {
    dataOf(await window.electronAPI.panels.setActivePanel(sessionId, panelId), 'Failed to set active panel');
  },

  async emitPanelEvent(panelId: string, eventType: PanelEventType, data: JsonValue): Promise<void> {
    await window.electronAPI.invoke('panels:emitEvent', panelId, eventType, data);
  },

  async getLayout(sessionId: string): Promise<SessionPanelLayout | null> {
    return dataOf(await window.electronAPI.invoke('panels:get-layout', sessionId), 'Failed to get panel layout') ?? null;
  },

  async setLayout(sessionId: string, layout: SessionPanelLayout | null): Promise<void> {
    dataOf(await window.electronAPI.invoke('panels:set-layout', sessionId, layout), 'Failed to set panel layout');
  },

  async clearPanelUnviewedContent(panelId: string): Promise<void> {
    // Clear the hasUnviewedContent flag and set status to 'stopped' for AI panels
    dataOf(await window.electronAPI.invoke('panels:clearUnviewedContent', panelId), 'Failed to clear unviewed content');
  }
};
