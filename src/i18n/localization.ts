import { localizeMap, localizeStrEnum } from "./localizeMap";

export class LocalizationManager {
  private static language: keyof typeof localizeMap = "en";

  public static async init() {
    // Recent Steam clients no longer expose the old LocalizationManager global.
    // Prefer the old client locale when present, otherwise use Steam's settings API.
    const legacy = (window as Window & {
      LocalizationManager?: { GetPreferredLocales?: () => string[]; m_rgLocalesToUse?: string[] };
    }).LocalizationManager;
    let preferred: string | undefined;
    try {
      preferred = legacy?.GetPreferredLocales?.()?.[0] ?? legacy?.m_rgLocalesToUse?.[0];
    } catch (error) {
      console.debug("[MangoPeel] Legacy locale unavailable", error);
    }
    if (!preferred) {
      try {
        preferred = await SteamClient.Settings.GetCurrentLanguage();
      } catch (error) {
        console.debug("[MangoPeel] Steam locale unavailable", error);
      }
    }
    this.language = this.resolveLanguage(preferred) ??
      this.resolveLanguage(typeof navigator !== "undefined" ? navigator.language : undefined) ?? "en";
    console.debug(`this.language=${this.language}`);
  }

  private static resolveLanguage(value: string | undefined): keyof typeof localizeMap | undefined {
    if (typeof value !== "string") return undefined;
    const steamLanguages: Record<string, string> = {
      english: "en", czech: "cs", german: "de", greek: "el", spanish: "es",
      latam: "es-419", french: "fr", italian: "it", japanese: "ja", koreana: "ko",
      korean: "ko", dutch: "nl", polish: "pl", portuguese: "pt", brazilian: "pt-br",
      romanian: "ro", russian: "ru", swedish: "sv", turkish: "tr", ukrainian: "uk",
      schinese: "zh-cn", tchinese: "zh-tw",
    };
    const normalized = value.toLowerCase().replace(/_/g, "-");
    const locale = steamLanguages[normalized] ?? normalized;
    const mapped = locale === "zh-hans" || locale.startsWith("zh-hans-") ? "zh-cn" :
      locale === "zh-hant" || locale.startsWith("zh-hant-") || locale === "zh-hk" ? "zh-tw" : locale;
    for (const candidate of [mapped, mapped.split("-")[0]]) {
      if (Object.prototype.hasOwnProperty.call(localizeMap, candidate)) {
        return candidate as keyof typeof localizeMap;
      }
    }
    return undefined;
  }

  public static getString(defaultString: localizeStrEnum) {
    const str =
      (localizeMap[this.language]?.strings as any)?.[defaultString] ??
      (localizeMap["en"]?.strings as any)?.[defaultString] ??
      defaultString;
    return str;
  }
}

