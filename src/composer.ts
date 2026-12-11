import type {
  AutocompleteItem,
  AutocompleteProvider,
} from "@oh-my-pi/pi-coding-agent/autocomplete/autocomplete";
import { findScopedSettings, Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import {
  cfgAutocompleteMaxVisible,
  cfgMagicKeyword,
  cfgMagicKeywordsEnabled,
  cfgSpellingAutocorrect,
  cfgSpellingAutocomplete,
  cfgSpellingTypoDetection,
  cfgTuiImeSafeCursor,
  cfgTuiVimMode,
  cfgTuiVimModeDisplay,
} from "@oh-my-pi/pi-coding-agent/modes/settings";
import { MAGIC_KEYWORDS, type MagicKeyword } from "@oh-my-pi/pi-coding-agent/modes/magic-keywords";
import type { ComposerAutocomplete } from "./tui/editor";

// shortcut: the host composer's internals are not exported, so the board's own editor draws no
// vim mode, spelling or IME-safe caret. The settings stay read (and visible) but inert.
export interface SpellingFeatures {
  typoDetection: boolean;
  autocorrect: boolean;
  /** The host's backend name (`auto`, `off`, a local model); inert here. */
  autocomplete: string;
}

/** Words the host's magic keywords would complete; kept for the settings contract. */
const MAGIC_KEYWORD_WORDS: readonly string[] = (MAGIC_KEYWORDS as readonly MagicKeyword[]).map(
  keyword => keyword.word,
);

export interface ComposerSettings {
  autocompleteMaxVisible: number;
  vimMode: boolean;
  vimModeDisplay: "text" | "icon" | "none";
  spelling: SpellingFeatures;
  imeSafeCursor: boolean;
  /** Empty when `magicKeywords.enabled` is off or every keyword is disabled. */
  magicKeywords: readonly string[];
}

export const DEFAULT_COMPOSER_SETTINGS: ComposerSettings = {
  autocompleteMaxVisible: 10,
  vimMode: false,
  vimModeDisplay: "text",
  spelling: { typoDetection: true, autocorrect: false, autocomplete: "auto" },
  imeSafeCursor: false,
  magicKeywords: MAGIC_KEYWORD_WORDS,
};

export function composerSettingsFrom(settings: Settings): ComposerSettings {
  const magicKeywords = cfgMagicKeywordsEnabled.get(settings)
    ? (MAGIC_KEYWORDS as readonly MagicKeyword[])
        .filter(keyword => cfgMagicKeyword[keyword.id as keyof typeof cfgMagicKeyword].get(settings))
        .map(keyword => keyword.word)
    : [];
  return {
    autocompleteMaxVisible: cfgAutocompleteMaxVisible.get(settings),
    vimMode: cfgTuiVimMode.get(settings),
    vimModeDisplay: cfgTuiVimModeDisplay.get(settings),
    spelling: {
      typoDetection: cfgSpellingTypoDetection.get(settings),
      autocorrect: cfgSpellingAutocorrect.get(settings),
      autocomplete: cfgSpellingAutocomplete.get(settings),
    },
    imeSafeCursor: cfgTuiImeSafeCursor.get(settings),
    magicKeywords,
  };
}

export async function readComposerSettings(cwd: string): Promise<ComposerSettings> {
  const settings = findScopedSettings(cwd) ?? (await Settings.loadReadOnly({ cwd }));
  return composerSettingsFrom(settings);
}

/** The board's provider: the host's own completion plus Tab completion for magic keywords. */
export function composerAutocomplete(
  settings: ComposerSettings,
  base: AutocompleteProvider,
): ComposerAutocomplete {
  const words = settings.magicKeywords;
  const mention = base as Partial<ComposerAutocomplete>;
  const tokenAt = (line: string, cursorCol: number): string =>
    line.slice(0, cursorCol).match(/[a-z][a-z-]*$/)?.[0] ?? "";
  const hotwords = (token: string) => ({
    items: words
      .filter(word => word !== token && word.startsWith(token))
      .map(value => ({ value, label: value, description: "magic keyword" })),
    prefix: token,
  });
  return {
    getSuggestions: (lines, cursorLine, cursorCol, signal, onPartial) =>
      base.getSuggestions(lines, cursorLine, cursorCol, signal, onPartial),
    getForceFileSuggestions: async (lines, cursorLine, cursorCol, signal) => {
      const token = tokenAt(lines[cursorLine] ?? "", cursorCol);
      if (token.length >= 2) {
        const found = hotwords(token);
        if (found.items.length > 0) return found;
      }
      return base.getForceFileSuggestions?.(lines, cursorLine, cursorCol, signal) ?? null;
    },
    applyCompletion: (lines, cursorLine, cursorCol, item, prefix) => {
      if (item.description !== "magic keyword") {
        return base.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
      }
      const current = lines[cursorLine] ?? "";
      const before = current.slice(0, cursorCol - prefix.length);
      return {
        lines: lines.map((line, index) =>
          index === cursorLine ? `${before}${item.value}${current.slice(cursorCol)}` : line,
        ),
        cursorLine,
        cursorCol: cursorCol - prefix.length + item.value.length,
      };
    },
    shouldTriggerFileCompletion: (lines, cursorLine, cursorCol) =>
      tokenAt(lines[cursorLine] ?? "", cursorCol).length >= 2 ||
      (base.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true),
    // The wrapper must forward the host's mention and inline-replacement paths, or the board
    // loses them the moment the wrapper sits in front of the captured provider.
    trySyncMentionCompletion: mention.trySyncMentionCompletion?.bind(base),
    getMentionSuggestions: mention.getMentionSuggestions?.bind(base),
    applyMentionCompletion: mention.applyMentionCompletion?.bind(base),
    trySyncInlineReplace: mention.trySyncInlineReplace?.bind(base),
  };
}
