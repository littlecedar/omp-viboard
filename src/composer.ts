import { readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fuzzyFind } from "@oh-my-pi/pi-natives";
import type {
  AutocompleteItem,
  AutocompleteProvider,
  SlashCommand,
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

/**
 * `@` file and `/` command completion. The host's combined provider is not an importable
 * surface in compiled omp (its module is absent from the bundled registry and its
 * `pi-natives` import fails under the extension graph's `?mtime` paths), so this keeps
 * the same contract over the host's native fuzzy finder.
 */
function fileAutocomplete(cwd: string, commands: readonly SlashCommand[]): AutocompleteProvider {
  const directoryEntries = (prefix: string): AutocompleteItem[] => {
    try {
      const items = readdirSync(resolve(cwd, prefix), { withFileTypes: true }).map(entry => {
        const isDirectory = entry.isDirectory();
        const relative = prefix === "" ? entry.name : `${prefix.replace(/\/$/, "")}/${entry.name}`;
        return {
          value: `@${relative}${isDirectory ? "/" : ""}`,
          label: `${entry.name}${isDirectory ? "/" : ""}`,
        };
      });
      return items
        .sort((a, b) => Number(b.value.endsWith("/")) - Number(a.value.endsWith("/")) || a.label.localeCompare(b.label))
        .slice(0, 100);
    } catch {
      return [];
    }
  };
  const files = async (prefix: string, signal?: AbortSignal): Promise<AutocompleteItem[]> => {
    const query = prefix.slice(1);
    if (query === "" || query.endsWith("/")) return directoryEntries(query);
    const result = await fuzzyFind({
      query,
      path: cwd,
      maxResults: 50,
      hidden: true,
      gitignore: true,
      cache: true,
      timeoutMs: 1_500,
      ...(signal ? { signal } : {}),
    });
    return result.matches.map(match => ({
      value: `@${match.path}${match.isDirectory ? "/" : ""}`,
      label: `${basename(match.path)}${match.isDirectory ? "/" : ""}`,
      description: match.path,
    }));
  };
  const commandItems = (prefix: string): AutocompleteItem[] => {
    const query = prefix.slice(1).toLowerCase();
    return commands
      .filter(command =>
        [command.name, ...(command.aliases ?? [])].some(name => name.toLowerCase().startsWith(query)),
      )
      .map(command => ({
        value: `/${command.name}`,
        label: `/${command.name}`,
        ...(command.description === undefined ? {} : { description: command.description }),
      }));
  };
  return {
    // shortcut: only a whitespace-delimited `@token` is recognized; `@"quoted paths"` complete up to the first space.
    getSuggestions: async (lines, cursorLine, cursorCol, signal) => {
      const line = lines[cursorLine] ?? "";
      const at = /(?:^|\s)(@[^\s]*)$/.exec(line.slice(0, cursorCol))?.[1];
      if (at !== undefined) return { items: await files(at, signal), prefix: at };
      const slash = line.slice(0, cursorCol);
      if (/^\/[^\s]*$/.test(slash)) return { items: commandItems(slash), prefix: slash };
      return null;
    },
    getForceFileSuggestions: async (lines, cursorLine, cursorCol, signal) => {
      const at = /(?:^|\s)(@[^\s]*)$/.exec((lines[cursorLine] ?? "").slice(0, cursorCol))?.[1];
      return at === undefined ? null : { items: await files(at, signal), prefix: at };
    },
    applyCompletion: (lines, cursorLine, cursorCol, item, prefix) => {
      const current = lines[cursorLine] ?? "";
      const before = current.slice(0, cursorCol - prefix.length);
      const suffix = item.value.endsWith("/") ? "" : " ";
      const next = `${before}${item.value}${suffix}${current.slice(cursorCol)}`;
      return {
        lines: lines.map((line, index) => (index === cursorLine ? next : line)),
        cursorLine,
        cursorCol: before.length + item.value.length + suffix.length,
      };
    },
  };
}

/** The board's provider: host file/slash completion plus Tab completion for magic keywords. */
export function composerAutocomplete(
  settings: ComposerSettings,
  cwd: string,
  commands: SlashCommand[] = [],
): AutocompleteProvider {
  const base = fileAutocomplete(cwd, commands);
  const words = settings.magicKeywords;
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
  };
}
