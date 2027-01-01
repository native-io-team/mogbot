/**
 * Who opens the preview pane beside the chat, and what it's showing
 * (`AgentPreviewPane`). Kept apart from the pane so cards can open it
 * without pulling the preview machinery into every chat render.
 */
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { agentColumns } from '../../lib/agentColumns';

export interface PreviewRequest {
  agentId: string;
  messageId: string;
  /** Start "Test it" as soon as the site is up. */
  test?: boolean;
  /** One of the message's `localLinks` (its index): preview that link's folder. */
  link?: number;
  /** "Open in browser" on a card: once the site answers, its address opens in the user's browser too. */
  inBrowser?: boolean;
  /** Bumps on every press, so pressing Preview again re-runs the open. */
  n: number;
  /**
   * Not a site: the agent's page in its own browser, live
   * (`AgentBrowserPane`). The turn it belongs to, so a finished one shows
   * its last picture.
   */
  browser?: { turnStartedAt: number };
}

export interface PreviewOpenOptions {
  test?: boolean;
  link?: number;
  inBrowser?: boolean;
}

interface AgentPreviewActions {
  open: (agentId: string, messageId: string, opts?: PreviewOpenOptions) => void;
  /** The agent's own browser, live, in the pane. */
  openBrowser: (agentId: string, turnStartedAt: number) => void;
  close: () => void;
  /** True while the pane is open (read at call time; doesn't re-render cards). */
  isOpen: () => boolean;
}

// Two contexts: cards read only the (stable) actions, so opening the pane
// doesn't re-render every card in the history.
const ActionsContext = createContext<AgentPreviewActions | null>(null);
const CurrentContext = createContext<PreviewRequest | null>(null);

/** The measured row the chat and the pane share (`lib/agentColumns`). */
export interface PreviewRow {
  row: number;
  sidebar: number;
}

interface PreviewRoomState {
  /** What `AgentsView` measured while the pane is open; null before, and in a compact window. */
  row: PreviewRow | null;
  setRow: Dispatch<SetStateAction<PreviewRow | null>>;
  /** With the pane open, the panel beside the chat was asked for from its button. */
  asked: boolean;
}

/** What a chat needs to place its panel while the pane is open. */
interface PanelRoom {
  /** The pane is open and the panel has no room beside the chat: it is tucked unless asked for. */
  tight: boolean;
  asked: boolean;
  setAsked: (asked: boolean) => void;
}

const RoomContext = createContext<PreviewRoomState | null>(null);
const PanelRoomContext = createContext<PanelRoom | null>(null);

/** Agents mode owns the pane; cards open it through this. */
export function AgentPreviewProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<PreviewRequest | null>(null);
  const [row, setRow] = useState<PreviewRow | null>(null);
  const [asked, setAsked] = useState(false);
  const openRef = useRef(false);
  const open = useCallback((agentId: string, messageId: string, opts?: PreviewOpenOptions) => {
    setAsked(false);
    openRef.current = true;
    setCurrent({
      agentId,
      messageId,
      test: opts?.test,
      link: opts?.link,
      inBrowser: opts?.inBrowser,
      n: Date.now(),
    });
  }, []);
  const openBrowser = useCallback((agentId: string, turnStartedAt: number) => {
    setAsked(false);
    openRef.current = true;
    setCurrent({ agentId, messageId: '', browser: { turnStartedAt }, n: Date.now() });
  }, []);
  const close = useCallback(() => {
    openRef.current = false;
    setCurrent(null);
    setAsked(false);
  }, []);
  const isOpen = useCallback(() => openRef.current, []);
  const actions = useMemo(
    () => ({ open, openBrowser, close, isOpen }),
    [open, openBrowser, close, isOpen]
  );
  const room = useMemo(() => ({ row, setRow, asked }), [row, asked]);
  const tight =
    current !== null &&
    row !== null &&
    agentColumns({ ...row, preview: true, panel: true }).panel === 'tucked';
  const panelRoom = useMemo(() => ({ tight, asked, setAsked }), [tight, asked]);
  return (
    <ActionsContext.Provider value={actions}>
      <CurrentContext.Provider value={current}>
        <RoomContext.Provider value={room}>
          <PanelRoomContext.Provider value={panelRoom}>{children}</PanelRoomContext.Provider>
        </RoomContext.Provider>
      </CurrentContext.Provider>
    </ActionsContext.Provider>
  );
}

/** `AgentsView`'s side: what it measured, and whether the panel was asked for. */
export const usePreviewRoom = () => useContext(RoomContext);

/** A chat's side: whether its panel has room beside it while the pane is open. */
export const usePanelRoom = () => useContext(PanelRoomContext);

/** Null outside Agents mode: cards then fall back to opening the project. */
export const useAgentPreview = () => useContext(ActionsContext);

/** What the pane is showing, or null when it's closed. */
export const useAgentPreviewRequest = () => useContext(CurrentContext);
