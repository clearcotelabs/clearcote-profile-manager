// A new Windows profile on a Windows computer: the page sees the Microsoft fonts this computer really has.
//
// Without this a Windows persona gets a font set drawn with its seed, which can leave out fonts the computer has
// (SC 363). Listing every font Windows and Office install follows the computer, and it can never over-claim: the engine shows a
// font only when it is in the list AND installed, so a PC without Office still shows none.
// The cost: new profiles on one PC share one font set, as several browsers on one real PC do.
//
// Sent as a captured profile that holds fonts and nothing else, for a profile with the hostFonts marker (a new one,
// src/lib/newProfile.ts). A saved profile without it keeps its fonts. The list grew after 0.52 (FULL_FONTS and
// FULL_WINDOWS11_FONTS: fonts genuine Chrome shows on the same PC and the first list left out); a profile made since has the
// marker hostFontsFull as well, and one made with 0.52 keeps the first list. Pure, like fpargs.ts. The font list is the SDK's
// (sdk/node/src/hostfonts.ts).

/** Every family Windows 10/11 and Microsoft Office install, less WINDOWS11_FACES (added for a Windows 11 claim).
 * The bare "Segoe UI Variable" is absent on purpose: genuine Chrome on Windows 11 reports it missing. */
export const WINDOWS_FONTS: readonly string[] = [
  "Agency FB", "Algerian", "Arial", "Arial Black", "Arial Narrow", "Arial Rounded MT Bold", "Bahnschrift",
  "Bahnschrift Light", "Bahnschrift SemiBold", "Bahnschrift SemiLight", "Baskerville Old Face", "Bauhaus 93",
  "Bell MT", "Berlin Sans FB", "Bernard MT Condensed", "Blackadder ITC", "Bodoni MT", "Bodoni MT Black",
  "Bodoni MT Condensed", "Bodoni MT Poster Compressed", "Book Antiqua", "Bookman Old Style", "Bookshelf Symbol 7",
  "Bradley Hand ITC", "Britannic Bold", "Broadway", "Brush Script MT", "Calibri", "Calibri Light", "Californian FB",
  "Calisto MT", "Cambria", "Cambria Math", "Candara", "Candara Light", "Cascadia Code", "Cascadia Mono",
  "Castellar", "Centaur", "Century", "Century Gothic", "Century Schoolbook", "Chiller", "Colonna MT",
  "Comic Sans MS", "Consolas", "Constantia", "Cooper Black", "Copperplate Gothic", "Copperplate Gothic Light",
  "Corbel", "Corbel Light", "Courier", "Courier New", "Curlz MT", "Ebrima", "Edwardian Script ITC", "Elephant",
  "Engravers MT", "Eras Bold ITC", "Eras Demi ITC", "Eras Light ITC", "Eras Medium ITC", "Felix Titling",
  "Footlight MT Light", "Forte", "Franklin Gothic", "Franklin Gothic Book", "Franklin Gothic Demi",
  "Franklin Gothic Demi Cond", "Franklin Gothic Heavy", "Franklin Gothic Medium", "Franklin Gothic Medium Cond",
  "Freestyle Script", "French Script MT", "Gabriola", "Gadugi", "Garamond", "Georgia", "Gigi", "Gill Sans MT",
  "Gill Sans MT Condensed", "Gill Sans MT Ext Condensed Bold", "Gill Sans Ultra Bold",
  "Gill Sans Ultra Bold Condensed", "Gloucester MT Extra Condensed", "Goudy Old Style", "Goudy Stout",
  "Haettenschweiler", "Harlow Solid Italic", "Harrington", "High Tower Text", "HoloLens MDL2 Assets", "Impact",
  "Imprint MT Shadow", "Informal Roman", "Ink Free", "Javanese Text", "Jokerman", "Juice ITC", "Kristen ITC",
  "Kunstler Script", "Leelawadee", "Leelawadee UI", "Lucida Bright", "Lucida Calligraphy", "Lucida Console",
  "Lucida Fax", "Lucida Handwriting", "Lucida Sans", "Lucida Sans Typewriter", "Lucida Sans Unicode", "Magneto",
  "Maiandra GD", "Malgun Gothic", "Marlett", "Matura MT Script Capitals", "Microsoft Himalaya",
  "Microsoft JhengHei", "Microsoft JhengHei Light", "Microsoft JhengHei UI", "Microsoft JhengHei UI Light",
  "Microsoft New Tai Lue", "Microsoft PhagsPa", "Microsoft Sans Serif", "Microsoft Tai Le", "Microsoft Uighur",
  "Microsoft YaHei", "Microsoft YaHei Light", "Microsoft YaHei UI", "Microsoft YaHei UI Light",
  "Microsoft Yi Baiti", "MingLiU-ExtB", "MingLiU_HKSCS-ExtB", "Mistral", "Modern No. 20", "Mongolian Baiti",
  "Monotype Corsiva", "MS Gothic", "MS Outlook", "MS PGothic", "MS Reference Sans Serif", "MS Reference Specialty",
  "MS Sans Serif", "MS Serif", "MS UI Gothic", "MT Extra", "MV Boli", "Myanmar Text", "Niagara Engraved",
  "Niagara Solid", "Nirmala UI", "NSimSun", "OCR A Extended", "Old English Text MT", "Onyx", "Palace Script MT",
  "Palatino Linotype", "Papyrus", "Papyrus Condensed", "Parchment", "Perpetua", "Perpetua Titling MT",
  "Perpetua Titling MT Light", "Playbill", "PMingLiU-ExtB", "Poor Richard", "Pristina", "Rage Italic", "Ravie",
  "Rockwell", "Rockwell Condensed", "Rockwell Extra Bold", "Script MT Bold", "Segoe MDL2 Assets", "Segoe Print",
  "Segoe Script", "Segoe UI", "Segoe UI Black", "Segoe UI Emoji", "Segoe UI Historic", "Segoe UI Light",
  "Segoe UI Semibold", "Segoe UI Symbol", "Showcard Gothic", "SimSun", "SimSun-ExtB", "Sitka Banner",
  "Sitka Display", "Sitka Heading", "Sitka Small", "Sitka Subheading", "Sitka Text", "Snap ITC", "Stencil",
  "Sylfaen", "Symbol", "Tahoma", "Tempus Sans ITC", "Times", "Times New Roman", "Trebuchet MS", "Tw Cen MT",
  "Tw Cen MT Condensed", "Tw Cen MT Condensed Extra Bold", "Verdana", "Viner Hand ITC", "Vivaldi",
  "Vladimir Script", "Webdings", "Wide Latin", "Wingdings", "Wingdings 2", "Wingdings 3", "Yu Gothic",
  "Yu Gothic Light", "Yu Gothic Medium", "Yu Gothic UI", "Yu Gothic UI Light", "Yu Gothic UI Semibold", "宋体",
  "微软雅黑", "ＭＳ ゴシック", "ＭＳ Ｐゴシック",
];

/** Families only Windows 11 installs. */
export const WINDOWS11_FACES: readonly string[] = [
  "Segoe Fluent Icons", "Segoe UI Variable Display", "Segoe UI Variable Small", "Segoe UI Variable Text",
];

/** Added to the list after 0.52, for profiles made since. */
export const FULL_FONTS: readonly string[] = ["Copperplate Gothic Bold", "Dubai", "Dubai Light", "Dubai Medium"];

/** Likewise, for a persona that claims Windows 11. */
export const FULL_WINDOWS11_FONTS: readonly string[] = [
  "MingLiU_MSCS-ExtB", "細明體_MSCS-ExtB", "Nirmala Text", "Nirmala Text Semilight", "Sans Serif Collection",
  "Segoe UI Variable Display Light", "Segoe UI Variable Small Light", "Segoe UI Variable Text Light",
  "Segoe UI Variable Text Semibold", "SimSun-ExtG",
];

/** The font list of a Windows persona that claims this UA-CH platformVersion (unset = Windows 11). `full` false = the
 * first list, for a profile made before the fonts above were added. */
export function windowsFontList(platformVersion?: unknown, full = true): string[] {
  const v = platformVersion === undefined || platformVersion === null ? "" : String(platformVersion).trim();
  const major = v.split(".")[0];
  const win11 = v === "" || (/^\d+$/.test(major) && Number(major) >= 13);
  return [
    ...WINDOWS_FONTS, ...(win11 ? WINDOWS11_FACES : []),
    ...(full ? FULL_FONTS : []), ...(full && win11 ? FULL_WINDOWS11_FONTS : []),
  ];
}

/** The part of a profile that decides it. */
export interface HostFontsInput {
  hostFonts?: boolean;
  fingerprint?: string;
  platform?: string;
  fingerprintProfile?: string;
  lightStealth?: boolean;
  extraArgs?: string[];
}

/** Whether this launch shows the computer's own Microsoft fonts. A captured fingerprint brings its own fonts, light
 *  stealth has no persona, and another computer's fonts are stand-ins; a profile in Extra flags is the user's. */
export function showsHostFonts(p: HostFontsInput, hostPlatform: string = "windows"): boolean {
  const seed = String(p.fingerprint ?? "").trim().toLowerCase();
  return p.hostFonts === true && hostPlatform === "windows" && seed !== "" && seed !== "off" &&
    String(p.platform || hostPlatform).toLowerCase() === "windows" &&
    !p.fingerprintProfile && !p.lightStealth &&
    !(p.extraArgs ?? []).some((a) => a.startsWith("--fingerprint-profile="));
}

/** The captured profile that carries the list, as the JSON text the engine reads. */
export function hostFontsJson(platformVersion?: unknown, full = true): string {
  return JSON.stringify({ fonts: { detected: windowsFontList(platformVersion, full) } });
}
