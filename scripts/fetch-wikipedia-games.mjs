#!/usr/bin/env node
/**
 * 日本語版 Wikipedia から主要ゲームのキャラと声優を取り、data/source/ に足す（docs/data-schema.md の形式）。
 *
 *   node scripts/fetch-wikipedia-games.mjs [--out data/source] [--refresh]
 *
 * - 対象は要件定義書の「主要ゲーム」（`GAMES`）。各作品の記事か「登場キャラクター」記事の、
 *   定義リスト（「; 名前」「: 声 - [[声優]]」）と表（名前と声の列）からキャラと日本語の声優を読む
 * - 声優は、名前が同じなら AniList 由来の声優に寄せる。いなければ Wikipedia 由来の声優を作る
 * - アニメ版にいる同じ名前のキャラ（作品名にゲームの名前を含む作品に登場するキャラ）は、同じキャラとしてまとめる
 * - fetch-anilist.mjs のあとに実行する。前回このスクリプトが足した行（ID が `:wp-` のもの、medium が game の配役）は
 *   消してから足し直すので、何度実行しても同じ結果になる。fetch-wikidata-images.mjs が足した画像は同じ ID の行に引き継ぐ
 * - Wikipedia は回数制限が厳しいので、記事は 8 秒おきに取り、scripts/.cache/ に置いて使い回す。取り直すときは `--refresh`
 * - 記事の本文は CC BY-SA 4.0。使うのは事実（キャラ名と声優の対応）だけで、出典として記事の URL を残す
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(name);
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const OUT = option("--out", join(here, "..", "data", "source"));
const REFRESH = args.includes("--refresh");
const CACHE = join(here, ".cache");
const UA = "CVerseDataCollector/0.1 (https://github.com/nico0748/cverse; portfolio project)";
const today = new Date().toISOString().slice(0, 10);

/**
 * 主要ゲーム。`match` はアニメ版の作品名に含まれていれば同じシリーズとみなす語（キャラの名寄せに使う）。
 */
export const GAMES = [
  { id: "wk:wp-fgo", title: "Fate/Grand Order", reading: "ふぇいとぐらんどおーだー", year: 2015, pages: ["Fate/Grand Orderの登場キャラクター"], match: ["Fate/Grand Order", "Fate/Grand Carnival"] },
  { id: "wk:wp-umamusume", title: "ウマ娘 プリティーダービー", reading: "うまむすめぷりてぃーだーびー", year: 2021, pages: ["ウマ娘 プリティーダービーの登場キャラクター"], match: ["ウマ娘"] },
  { id: "wk:wp-genshin", title: "原神", reading: "げんしん", year: 2020, pages: ["原神"], match: ["原神"] },
  { id: "wk:wp-starrail", title: "崩壊：スターレイル", reading: "ほうかいすたーれいる", year: 2023, pages: ["崩壊:スターレイル"], match: ["スターレイル"] },
  { id: "wk:wp-zzz", title: "ゼンレスゾーンゼロ", reading: "ぜんれすぞーんぜろ", year: 2024, pages: ["ゼンレスゾーンゼロ"], match: ["ゼンレスゾーンゼロ"] },
  { id: "wk:wp-bluearchive", title: "ブルーアーカイブ", reading: "ぶるーあーかいぶ", year: 2021, pages: ["ブルーアーカイブ -Blue Archive-の登場キャラクター"], match: ["ブルーアーカイブ"] },
  { id: "wk:wp-pjsekai", title: "プロジェクトセカイ カラフルステージ! feat. 初音ミク", reading: "ぷろじぇくとせかいからふるすてーじ", year: 2020, pages: ["プロジェクトセカイの登場人物"], match: ["プロジェクトセカイ"] },
  { id: "wk:wp-gakumas", title: "学園アイドルマスター", reading: "がくえんあいどるますたー", year: 2024, pages: ["学園アイドルマスター"], match: ["学園アイドルマスター"] },
  { id: "wk:wp-nikke", title: "勝利の女神：NIKKE", reading: "しょうりのめがみにけ", year: 2022, pages: ["勝利の女神:NIKKE"], match: ["NIKKE"] },
  { id: "wk:wp-granblue", title: "グランブルーファンタジー", reading: "ぐらんぶるーふぁんたじー", year: 2014, pages: ["グランブルーファンタジー"], match: ["グランブルーファンタジー", "GRANBLUE FANTASY", "ぐらぶるっ"] },
  { id: "wk:wp-deresute", title: "アイドルマスター シンデレラガールズ スターライトステージ", reading: "あいどるますたーしんでれらがーるずすたーらいとすてーじ", year: 2015, pages: ["アイドルマスター シンデレラガールズの登場人物"], match: ["シンデレラガールズ"] },
  { id: "wk:wp-enstars", title: "あんさんぶるスターズ!!", reading: "あんさんぶるすたーず", year: 2015, pages: ["あんさんぶるスターズ!!"], match: ["あんさんぶるスターズ"] },
  { id: "wk:wp-wutheringwaves", title: "鳴潮", reading: "めいちょう", year: 2024, pages: ["鳴潮"], match: ["鳴潮"] },
  { id: "wk:wp-garupa", title: "バンドリ! ガールズバンドパーティ!", reading: "ばんどりがーるずばんどぱーてぃ", year: 2017, pages: ["BanG Dream!の登場人物"], match: ["BanG Dream", "バンドリ", "MyGO", "Ave Mujica"] },
  { id: "wk:wp-arknights", title: "アークナイツ", reading: "あーくないつ", year: 2020, pages: ["アークナイツ"], match: ["アークナイツ"] },
  { id: "wk:wp-heavenburnsred", title: "ヘブンバーンズレッド", reading: "へぶんばーんずれっど", year: 2022, pages: ["ヘブンバーンズレッド"], match: ["ヘブンバーンズレッド"] },
  { id: "wk:wp-twisted", title: "ディズニー ツイステッドワンダーランド", reading: "でぃずにーついすてっどわんだーらんど", year: 2020, pages: ["ディズニー ツイステッドワンダーランドの登場キャラクター"], match: ["ツイステッドワンダーランド"] },
  { id: "wk:wp-endfield", title: "アークナイツ：エンドフィールド", reading: "あーくないつえんどふぃーるど", year: 2026, pages: ["アークナイツ:エンドフィールド"], match: ["エンドフィールド"] },
  { id: "wk:wp-shadowverse", title: "Shadowverse", reading: "しゃどうばーす", year: 2016, pages: ["Shadowverse"], match: ["シャドウバース", "Shadowverse"] },
  { id: "wk:wp-idolish7", title: "アイドリッシュセブン", reading: "あいどりっしゅせぶん", year: 2015, pages: ["アイドリッシュセブン"], match: ["アイドリッシュセブン"] },
  { id: "wk:wp-shinycolors", title: "アイドルマスター シャイニーカラーズ", reading: "あいどるますたーしゃいにーからーず", year: 2018, pages: ["アイドルマスター シャイニーカラーズ"], match: ["シャイニーカラーズ"] },
  { id: "wk:wp-identityv", title: "IdentityV 第五人格", reading: "あいでんてぃてぃふぁいぶだいごじんかく", year: 2018, pages: ["IdentityV 第五人格"], match: ["第五人格"] },
  { id: "wk:wp-priconne", title: "プリンセスコネクト!Re:Dive", reading: "ぷりんせすこねくとりだいぶ", year: 2018, pages: ["プリンセスコネクト!Re:Dive"], match: ["プリンセスコネクト"] },
  { id: "wk:wp-mementomori", title: "メメントモリ", reading: "めめんともり", year: 2022, pages: ["メメントモリ (ゲーム)"], match: ["メメントモリ"] },
  { id: "wk:wp-loveanddeepspace", title: "恋と深空", reading: "こいとしんくう", year: 2024, pages: ["恋と深空"], match: ["恋と深空"] },
  // 2026-12: 種類を広げる（家庭用の RPG・ADV・アクション・格闘、女性向け、アイドル、ほかの基本無料ゲーム）
  { id: "wk:wp-persona3", title: "ペルソナ3", reading: "ぺるそなすりー", year: 2006, pages: ["ペルソナ3"], match: ["ペルソナ3", "PERSONA3"] },
  { id: "wk:wp-persona4", title: "ペルソナ4", reading: "ぺるそなふぉー", year: 2008, pages: ["ペルソナ4"], match: ["ペルソナ4"] },
  { id: "wk:wp-persona5", title: "ペルソナ5", reading: "ぺるそなふぁいぶ", year: 2016, pages: ["ペルソナ5"], match: ["ペルソナ5", "PERSONA5"] },
  { id: "wk:wp-fe3h", title: "ファイアーエムブレム 風花雪月", reading: "ふぁいあーえむぶれむふうかせつげつ", year: 2019, pages: ["ファイアーエムブレム 風花雪月"], match: ["風花雪月"] },
  { id: "wk:wp-feengage", title: "ファイアーエムブレム エンゲージ", reading: "ふぁいあーえむぶれむえんげーじ", year: 2023, pages: ["ファイアーエムブレム エンゲージ"], match: ["ファイアーエムブレム エンゲージ"] },
  { id: "wk:wp-tos", title: "テイルズ オブ シンフォニア", reading: "ているずおぶしんふぉにあ", year: 2003, pages: ["テイルズ オブ シンフォニア"], match: ["シンフォニア"] },
  { id: "wk:wp-tov", title: "テイルズ オブ ヴェスペリア", reading: "ているずおぶゔぇすぺりあ", year: 2008, pages: ["テイルズ オブ ヴェスペリア"], match: ["ヴェスペリア"] },
  { id: "wk:wp-tox", title: "テイルズ オブ エクシリア", reading: "ているずおぶえくしりあ", year: 2011, pages: ["テイルズ オブ エクシリア"], match: ["エクシリア"] },
  { id: "wk:wp-tob", title: "テイルズ オブ ベルセリア", reading: "ているずおぶべるせりあ", year: 2016, pages: ["テイルズ オブ ベルセリア"], match: ["ベルセリア"] },
  { id: "wk:wp-toarise", title: "テイルズ オブ アライズ", reading: "ているずおぶあらいず", year: 2021, pages: ["テイルズ オブ アライズ"], match: ["テイルズ オブ アライズ"] },
  { id: "wk:wp-xenoblade", title: "ゼノブレイド", reading: "ぜのぶれいど", year: 2010, pages: ["ゼノブレイド"], match: [] },
  { id: "wk:wp-xenoblade2", title: "ゼノブレイド2", reading: "ぜのぶれいどつー", year: 2017, pages: ["ゼノブレイド2"], match: [] },
  { id: "wk:wp-xenoblade3", title: "ゼノブレイド3", reading: "ぜのぶれいどすりー", year: 2022, pages: ["ゼノブレイド3"], match: [] },
  { id: "wk:wp-sennokiseki", title: "英雄伝説 閃の軌跡", reading: "えいゆうでんせつせんのきせき", year: 2013, pages: ["英雄伝説 閃の軌跡"], match: ["閃の軌跡"] },
  { id: "wk:wp-ff7r", title: "ファイナルファンタジーVII リメイク", reading: "ふぁいなるふぁんたじーせぶんりめいく", year: 2020, pages: ["ファイナルファンタジーVII リメイク"], match: ["ファイナルファンタジーVII", "FINAL FANTASY VII"] },
  { id: "wk:wp-ff15", title: "ファイナルファンタジーXV", reading: "ふぁいなるふぁんたじーふぃふてぃーん", year: 2016, pages: ["ファイナルファンタジーXV"], match: ["ファイナルファンタジーXV", "FINAL FANTASY XV"] },
  { id: "wk:wp-ff16", title: "ファイナルファンタジーXVI", reading: "ふぁいなるふぁんたじーしっくすてぃーん", year: 2023, pages: ["ファイナルファンタジーXVI"], match: [] },
  { id: "wk:wp-dq11", title: "ドラゴンクエストXI 過ぎ去りし時を求めて", reading: "どらごんくえすとじゅういちすぎさりしときをもとめて", year: 2017, pages: ["ドラゴンクエストXI 過ぎ去りし時を求めて"], match: [] },
  { id: "wk:wp-smt5", title: "真・女神転生V", reading: "しんめがみてんせいふぁいぶ", year: 2021, pages: ["真・女神転生V"], match: [] },
  { id: "wk:wp-bravelydefault", title: "ブレイブリーデフォルト", reading: "ぶれいぶりーでふぉると", year: 2012, pages: ["ブレイブリーデフォルト"], match: [] },
  { id: "wk:wp-nierautomata", title: "ニーア オートマタ", reading: "にーあおーとまた", year: 2017, pages: ["ニーア オートマタ"], match: ["NieR:Automata", "ニーア オートマタ"] },
  { id: "wk:wp-zeldatotk", title: "ゼルダの伝説 ティアーズ オブ ザ キングダム", reading: "ぜるだのでんせつてぃあーずおぶざきんぐだむ", year: 2023, pages: ["ゼルダの伝説 ティアーズ オブ ザ キングダム"], match: [] },
  { id: "wk:wp-danganronpa", title: "ダンガンロンパ 希望の学園と絶望の高校生", reading: "だんがんろんぱきぼうのがくえんとぜつぼうのこうこうせい", year: 2010, pages: ["ダンガンロンパ 希望の学園と絶望の高校生"], match: ["ダンガンロンパ"] },
  { id: "wk:wp-danganronpa2", title: "スーパーダンガンロンパ2 さよなら絶望学園", reading: "すーぱーだんがんろんぱつーさよならぜつぼうがくえん", year: 2012, pages: ["スーパーダンガンロンパ2 さよなら絶望学園"], match: ["ダンガンロンパ"] },
  { id: "wk:wp-danganronpav3", title: "ニューダンガンロンパV3 みんなのコロシアイ新学期", reading: "にゅーだんがんろんぱぶいすりー", year: 2017, pages: ["ニューダンガンロンパV3 みんなのコロシアイ新学期"], match: [] },
  { id: "wk:wp-13sentinels", title: "十三機兵防衛圏", reading: "じゅうさんきへいぼうえいけん", year: 2019, pages: ["十三機兵防衛圏"], match: ["十三機兵防衛圏"] },
  { id: "wk:wp-daigyakuten", title: "大逆転裁判", reading: "だいぎゃくてんさいばん", year: 2015, pages: ["大逆転裁判"], match: [] },
  { id: "wk:wp-steinsgate", title: "STEINS;GATE", reading: "しゅたいんずげーと", year: 2009, pages: ["STEINS;GATE"], match: ["STEINS;GATE", "シュタインズ・ゲート"] },
  { id: "wk:wp-fsn", title: "Fate/stay night", reading: "ふぇいとすていないと", year: 2004, pages: ["Fate/stay night"], match: ["Fate/stay night"] },
  { id: "wk:wp-yakuza", title: "龍が如く", reading: "りゅうがごとく", year: 2005, pages: ["龍が如くシリーズの登場人物"], match: ["龍が如く"] },
  { id: "wk:wp-sf6", title: "ストリートファイター6", reading: "すとりーとふぁいたーしっくす", year: 2023, pages: ["ストリートファイター6"], match: ["ストリートファイター"] },
  { id: "wk:wp-blazblue", title: "BLAZBLUE", reading: "ぶれいぶるー", year: 2008, pages: ["BLAZBLUE"], match: ["BLAZBLUE", "ブレイブルー"] },
  { id: "wk:wp-honkai3", title: "崩壊3rd", reading: "ほうかいさーど", year: 2016, pages: ["崩壊3rd"], match: ["崩壊3rd"] },
  { id: "wk:wp-pgr", title: "パニシング:グレイレイヴン", reading: "ぱにしんぐぐれいれいゔん", year: 2021, pages: ["パニシング:グレイレイヴン"], match: [] },
  { id: "wk:wp-toweroffantasy", title: "幻塔", reading: "げんとう", year: 2022, pages: ["Tower of Fantasy（幻塔）"], match: [] },
  { id: "wk:wp-girlsfrontline", title: "ドールズフロントライン", reading: "どーるずふろんとらいん", year: 2018, pages: ["ドールズフロントライン"], match: ["ドールズフロントライン"] },
  { id: "wk:wp-shironeko", title: "白猫プロジェクト", reading: "しろねこぷろじぇくと", year: 2014, pages: ["白猫プロジェクト"], match: ["白猫プロジェクト"] },
  { id: "wk:wp-megido72", title: "メギド72", reading: "めぎどななじゅうに", year: 2017, pages: ["メギド72"], match: [] },
  { id: "wk:wp-towatsugai", title: "トワツガイ", reading: "とわつがい", year: 2023, pages: ["トワツガイ"], match: [] },
  { id: "wk:wp-toukenranbu", title: "刀剣乱舞ONLINE", reading: "とうけんらんぶおんらいん", year: 2015, pages: ["刀剣乱舞"], match: ["刀剣乱舞"] },
  { id: "wk:wp-millionlive", title: "アイドルマスター ミリオンライブ! シアターデイズ", reading: "あいどるますたーみりおんらいぶしあたーでいず", year: 2017, pages: ["アイドルマスター ミリオンライブ!の登場人物"], match: ["ミリオンライブ"] },
  { id: "wk:wp-sidem", title: "アイドルマスター SideM", reading: "あいどるますたーさいどえむ", year: 2015, pages: ["アイドルマスター SideMの登場人物"], match: ["SideM"] },
  { id: "wk:wp-utapri", title: "うたの☆プリンスさまっ♪", reading: "うたのぷりんすさまっ", year: 2010, pages: ["うたの☆プリンスさまっ♪"], match: ["うたの☆プリンスさまっ♪", "うたの☆プリンス"] },
  { id: "wk:wp-a3", title: "A3!", reading: "えーすりー", year: 2017, pages: ["A3!"], match: ["A3!"] },
  { id: "wk:wp-d4dj", title: "D4DJ Groovy Mix", reading: "でぃーふぉーでぃーじぇいぐるーびーみっくす", year: 2020, pages: ["D4DJ"], match: ["D4DJ"] },
  { id: "wk:wp-hakuoki", title: "薄桜鬼 〜新選組奇譚〜", reading: "はくおうきしんせんぐみきたん", year: 2008, pages: ["薄桜鬼 〜新選組奇譚〜"], match: ["薄桜鬼"] },
  { id: "wk:wp-corda", title: "金色のコルダ", reading: "きんいろのこるだ", year: 2003, pages: ["金色のコルダ"], match: ["金色のコルダ"] },
  { id: "wk:wp-tokimekigs", title: "ときめきメモリアル Girl's Side", reading: "ときめきめもりあるがーるずさいど", year: 2002, pages: ["ときめきメモリアル Girl's Side"], match: [] },
  { id: "wk:wp-yumeoukoku", title: "夢王国と眠れる100人の王子様", reading: "ゆめおうこくとねむれるひゃくにんのおうじさま", year: 2015, pages: ["夢王国と眠れる100人の王子様"], match: ["夢王国"] },
  { id: "wk:wp-standmyheroes", title: "スタンドマイヒーローズ", reading: "すたんどまいひーろーず", year: 2017, pages: ["スタンドマイヒーローズ"], match: ["スタンドマイヒーローズ"] },
  { id: "wk:wp-worlddaistar", title: "ワールドダイスター 夢のステラリウム", reading: "わーるどだいすたーゆめのすてらりうむ", year: 2023, pages: ["ワールドダイスター 夢のステラリウム"], match: ["ワールドダイスター"] },
];

/** ゲームの照合語（作品名の一部）。キャラ名にこれが入っていれば、作品名を拾ったものとして捨てる。 */
const WORK_WORDS = GAMES.flatMap((g) => g.match).filter((w) => w.length >= 4);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let lastCall = 0;
const pageUrl = (title) => `https://ja.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;

/** 記事の wikitext を取る。キャッシュがあればそれを使う。 */
async function wikitext(title) {
  const key = createHash("sha1").update(`wp:${title}`).digest("hex").slice(0, 16);
  const file = join(CACHE, `wp-${key}.wiki`);
  if (!REFRESH) {
    try {
      return await readFile(file, "utf8");
    } catch {
      // キャッシュに無ければ取りに行く。
    }
  }
  for (let attempt = 1; attempt <= 6; attempt++) {
    await sleep(Math.max(0, lastCall + 8000 - Date.now()));
    lastCall = Date.now();
    const url = `https://ja.wikipedia.org/w/index.php?${new URLSearchParams({ title, action: "raw" })}`;
    let response;
    try {
      response = await fetch(url, { headers: { "User-Agent": UA } });
    } catch (error) {
      console.warn(`  通信に失敗（${attempt} 回目）: ${error.message}`);
      await sleep(15000 * attempt);
      continue;
    }
    if (response.status === 429 || response.status >= 500) {
      console.warn(`  混み合っているので待ちます（${response.status}、${attempt} 回目）`);
      await sleep(30000 * attempt);
      continue;
    }
    if (!response.ok) throw new Error(`${title}: ${response.status}`);
    const text = await response.text();
    if (/^#(REDIRECT|転送)/i.test(text)) throw new Error(`${title} は転送ページです（→ ${text.match(/\[\[([^\]]+)\]\]/)?.[1]}）。転送先の記事名を GAMES に書いてください`);
    await mkdir(CACHE, { recursive: true });
    await writeFile(file, text);
    return text;
  }
  throw new Error(`${title} を取得できませんでした`);
}

// ---- wikitext の読み取り ----

/** 入れ子の {{…}} を外す。ruby は親文字だけ残す。 */
function stripTemplates(s) {
  let out = s;
  for (let i = 0; i < 6; i++) {
    const next = out
      .replace(/\{\{\s*(?:ruby|読み仮名|読み仮名_ruby不使用)\s*\|([^{}|]*)\|[^{}]*\}\}/gi, "$1")
      .replace(/\{\{\s*(?:仮リンク|ill)\s*\|([^{}|]*)(?:\|[^{}]*)?\}\}/gi, "$1")
      .replace(/\{\{\s*(?:Nowrap|nowrap|nobr|Nobr|Vanc|vanc|Visible anchor|visible anchor|軌跡人物|lang\|[a-z-]+)\s*\|([^{}|]*)(?:\|[^{}]*)?\}\}/g, "$1")
      .replace(/\{\{[^{}]*\}\}/g, "");
    if (next === out) break;
    out = next;
  }
  return out;
}

/** 表示される文字だけにする（参照、テンプレート、リンク、強調、HTML を外す）。 */
/** リンクを表示名にする（テンプレートの中のリンクも先に外す。例: {{ruby|[[胡桃 (原神)|胡桃]]|フータオ}}）。 */
const delink = (s) => s.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1");

export function plain(s) {
  return stripTemplates(
    delink(s)
      .replace(/<ref[^>]*\/>/g, "")
      .replace(/<ref[^>]*>[\s\S]*?<\/ref>/g, "")
      .replace(/<!--[\s\S]*?-->/g, ""),
  )
    .replace(/\[https?:\S+\s([^\]]*)\]/g, "$1")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/'{2,}/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const KANA = /^[ぁ-ゖー・\s　]+$/;
const toHira = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/** 見出しの名前から、名前と読みを取り出す。「七神 リン（なながみ リン）」→ 七神 リン / なながみりん */
/** かっこの外にある区切りだけで分ける（「島原 エレナ（しまばら えれな / Elena）」のかっこの中の / では分けない）。 */
function splitOutsideParens(text, separator) {
  // かっこの中を伏せた同じ長さの文字列で区切りを探す（UTF-16 の位置をそろえるため 1 単位ずつ）。
  let depth = 0;
  let masked = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "（" || ch === "(") depth++;
    masked += depth > 0 ? "\u0000" : ch;
    if ((ch === "）" || ch === ")") && depth > 0) depth--;
  }
  const parts = [];
  let from = 0;
  const re = new RegExp(separator.source, "g");
  for (const m of masked.matchAll(re)) {
    parts.push(text.slice(from, m.index));
    from = m.index + m[0].length;
  }
  parts.push(text.slice(from));
  return parts.map((x) => x.trim()).filter(Boolean);
}

export function splitName(raw) {
  const rubyReading = delink(raw).match(/\{\{\s*(?:ruby|読み仮名|読み仮名_ruby不使用)\s*\|[^{}|]*\|([^{}|]*)\}\}/i)?.[1];
  // 「ジン＝キサラギ「JIN KISARAGI」☆」の英字表記と記号は名前ではない。
  // 「ν-No.13-」のように、かなも漢字も無いかぎ括弧の中身も同じ。名前全体がかぎ括弧（「アカリ」）なら外す。
  let text = plain(raw)
    .replace(/「[^」ぁ-んァ-ヶ一-龯]*」/g, "")
    .replace(/[☆★]/g, "")
    .trim()
    .replace(/^「([^「」]+)」$/, "$1");
  // 「名前 / 別名」「名前 - 説明」の後ろはふつう名前ではない。ただし「{{Anchors|坂本竜司}} スカル / 坂本 竜司（さかもと りゅうじ）」の
  // ように、コードネームが先に来て記事の目印（Anchors）が本名を指すときは、その名前を使う。
  // （「コッコロ / 棗 こころ」のように前の名前で呼ばれるキャラも多いので、目印が無ければ前の名前のまま。）
  const PAREN = /^(.*?)\s*[（(]([^）)]*)[）)]\s*$/;
  const squash = (x) => x.replace(PAREN, "$1").replace(/[\s　・=＝]/g, "");
  const parts = splitOutsideParens(text, /\s[\/／]\s*|\s*[\/／]\s/);
  const anchors = [...String(raw).matchAll(/\{\{\s*Anchors?\s*\|([^{}]*)\}\}/gi)].flatMap((m) => m[1].split("|").map(squash));
  const pick = Math.max(0, parts.findIndex((x) => anchors.includes(squash(x))));
  text = (parts[pick] ?? text).split(/\s[-‐－–]\s/)[0].trim();
  // かっこの読みは、そのすぐ前の名前のもの。
  let reading;
  const paren = text.match(PAREN);
  if (paren) {
    text = paren[1].trim();
    const inside = paren[2].trim();
    if (KANA.test(toHira(inside))) reading = toHira(inside).replace(/[\s　・]/g, "");
  }
  if (!reading && rubyReading && KANA.test(toHira(rubyReading))) reading = toHira(rubyReading).replace(/[\s　・]/g, "");
  if (!reading && KANA.test(toHira(text))) reading = toHira(text).replace(/[\s　・]/g, "");
  return { name: text, reading };
}

/** 脚注のテンプレート（{{efn2|…『[[衛宮さんちの今日のごはん]]』…}} など）を中身ごと外す。入れ子のテンプレートも数える。 */
const FOOTNOTE = /^\{\{\s*(?:efn2?|efn-[a-z]+|refnest|notetag|注釈|sfn|要出典|要検証|要ページ番号)\s*[|}]/i;
export function withoutFootnotes(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text.startsWith("{{", i) && FOOTNOTE.test(text.slice(i, i + 40))) {
      let depth = 0;
      let j = i;
      for (; j < text.length; j++) {
        if (text.startsWith("{{", j)) depth++, j++;
        else if (text.startsWith("}}", j)) {
          depth--;
          j++;
          if (depth === 0) break;
        }
      }
      i = j + 1;
      continue;
    }
    out += text[i++];
  }
  return out;
}

const NOT_A_NAME = /^(なし|不明|未定|非公開|\?+|？+|-|—|―|ー|N\/A|無し)$/;
/** 交代の理由として書かれたリンク（「→ 声優B（[[突発性難聴]]のため）」）を声優と取り違えない。 */
const NOT_A_PERSON = /難聴|療養|休業|降板|病気|体調|逝去|死去|引退/;

/**
 * 「声 - 」の後ろから声優の名前を取り出す。交代（→）や複数（、）はすべて返す。
 * 返すのは表示名と、リンク先の記事名（あれば）。
 */
export function parseVoices(credit) {
  const head = withoutFootnotes(
    credit.replace(/<ref[^>]*\/>/g, "").replace(/<ref[^>]*>[\s\S]*?<\/ref>/g, ""),
  ).split(/\s[\/／]\s/)[0];
  const voices = [];
  const seen = new Set();
  const push = (name, article, linked, afterArrow) => {
    // 「釘宮理恵 他」の「他」は名前ではない。
    const n = name.replace(/[（(][^）)]*[）)]/g, "").replace(/\s+/g, " ").trim().replace(/\s*(?:他|ほか)$/, "");
    if (!n || NOT_A_NAME.test(n) || NOT_A_PERSON.test(n) || n.length > 20 || /[A-Za-z]{3,}/.test(n) || seen.has(n)) return;
    seen.add(n);
    voices.push({ name: n, article, linked, afterArrow });
  };
  // リンクを目印に置き換えてから区切る。リンクの有無にかかわらず、書かれた順に名前を残す。
  // 「→」の後ろの人だけが交代（afterArrow）。「、」などで並んだ人は同時に演じている。
  const links = [];
  const masked = head
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, label) => `\u0000${links.push({ target, label }) - 1}\u0000`)
    .replace(/[（(][^）)]*[）)]/g, "");
  const parts = masked.split(/([、,，→]|\s+と\s+)/);
  for (let i = 0; i < parts.length; i += 2) {
    const afterArrow = i > 0 && parts[i - 1] === "→";
    const part = parts[i];
    const refs = [...part.matchAll(/\u0000(\d+)\u0000/g)];
    if (refs.length) {
      for (const [, k] of refs) push(links[k].label ?? links[k].target, links[k].target, true, afterArrow);
      continue;
    }
    // 「上田麗奈 小野大輔」のように空白で並んだ 2 人。「上田 麗奈」（姓と名の間の空白）は分けない。
    const tokens = plain(part).trim().split(/\s+/);
    if (tokens.length > 1 && tokens.every((t) => Array.from(t).length >= 3)) tokens.forEach((t) => push(t, undefined, false, afterArrow));
    else push(plain(part), undefined, false, afterArrow);
  }
  return voices;
}

const CREDIT = /^[:：]+\*?\s*(?:\[\[声優\|)?(?:声|声優|CV|キャラクターボイス)(?:\]\])?\s*[-－‐–:：]\s*(.+)$/;

/** 定義リスト（「; 名前」の次の行に「: 声 - 声優」）を読む。 */
export function parseDefinitionLists(text) {
  const out = [];
  let current = null;
  for (const line of text.split("\n")) {
    if (/^;[^;:]/.test(line)) {
      current = line.slice(1).split(/\s:\s/)[0];
      // 「; 名前 : 声 - 声優」のように 1 行に書かれていることもある。
      const inline = line.match(/\s:\s*(?:声|声優)\s*[-－‐–:：]\s*(.+)$/);
      if (inline) {
        out.push({ raw: current, voices: parseVoices(inline[1]) });
        current = null;
      }
      continue;
    }
    if (/^[^:;]/.test(line) || line.startsWith(":;")) {
      if (/^=/.test(line)) current = null;
      continue;
    }
    const credit = line.match(CREDIT);
    if (credit && current) {
      out.push({ raw: current, voices: parseVoices(credit[1]) });
      current = null;
    }
  }
  return out;
}

const CELL_ATTRS = /^\s*((?:[a-z-]+\s*=\s*(?:"[^"]*"|\S+)\s*)+)\|(?!\|)(.*)$/is;

/** 表のセルから属性（style=… |）を外す。属性が空の「|中身」の頭の区切りも外す。 */
function cellText(cell) {
  const m = cell.match(CELL_ATTRS);
  return (m ? m[2] : cell).replace(/^\|(?!\|)/, "").trim();
}

/** セルの rowspan / colspan（属性の部分だけを見る）。 */
function cellSpan(cell, name) {
  const attrs = cell.match(CELL_ATTRS)?.[1] ?? "";
  return Math.max(1, Number(attrs.match(new RegExp(`${name}\\s*=\\s*"?(\\d+)`, "i"))?.[1] ?? 1));
}

/**
 * 行ごとのセル（属性付きの生の文字列）を、rowspan と colspan を展開した列の並びにする。
 * 「刀派」のように上の行から続くセルがある行も、声優の列の位置がずれない。
 */
export function layoutRows(rawRows) {
  const carry = [];
  let cellId = 0;
  return rawRows.map((cells) => {
    const out = [];
    // 列ごとに、もとのどのセルから来たか（colspan・rowspan で広がったセルは同じ番号）。
    out.origin = [];
    let col = 0;
    const fill = () => {
      while (carry[col]?.left > 0) {
        out[col] = carry[col].text;
        out.origin[col] = carry[col].id;
        carry[col].left--;
        col++;
      }
    };
    for (const raw of cells) {
      fill();
      const text = cellText(raw);
      const rows = cellSpan(raw, "rowspan");
      const cols = cellSpan(raw, "colspan");
      const id = cellId++;
      for (let k = 0; k < cols; k++) {
        out[col] = text;
        out.origin[col] = id;
        carry[col] = rows > 1 ? { text, left: rows - 1, id } : undefined;
        col++;
      }
    }
    fill();
    return out;
  });
}

/**
 * 表（wikitable）を読む。見出しに「名前」「真名」「名称」の列と、「声」「声優」の列がある表だけを対象にする。
 * 声の列が「日本語・中国語…」に分かれている表は、最初（日本語）の列を使う。
 */
export function parseTables(text) {
  const out = [];
  const tables = text.match(/\{\|[\s\S]*?\n\|\}/g) ?? [];
  for (const table of tables) {
    const rows = layoutRows(
      table.split(/\n\|-[^\n]*/).map((row) =>
        row
          .split("\n")
          .filter((l) => /^[|!]/.test(l) && !/^\{\||^\|\}|^\|\+/.test(l))
          .flatMap((l) => l.slice(1).split(/\|\||!!/)),
      ),
    );
    const headers = rows.filter((r, i) => i < 3 && table.split(/\n\|-[^\n]*/)[i].split("\n").some((l) => l.startsWith("!")));
    if (!headers.length) continue;
    // 「colspan=2|名前」は名前の列が 2 つある（日本語・英語）。列の位置は colspan を数えて求める。
    const raw = table.split(/\n\|-[^\n]*/)[0].split("\n").filter((l) => l.startsWith("!")).flatMap((l) => l.slice(1).split("!!"));
    let col = 0;
    let nameCol = -1;
    let voiceCol = -1;
    raw.forEach((h, i) => {
      const span = Number(h.match(/colspan\s*=\s*"?(\d+)/)?.[1] ?? 1);
      const label = plain(cellText(h));
      if (nameCol < 0 && /名前|真名|名称|キャラクター/.test(label)) nameCol = col;
      if (voiceCol < 0 && /声/.test(label)) voiceCol = col;
      col += span;
    });
    if (nameCol < 0 || voiceCol < 0) continue;
    for (const row of rows.slice(headers.length)) {
      if (row.length <= voiceCol || !row[nameCol]) continue;
      // 名前と声の列が 1 つのセル（「! colspan=6 | 中国本土」のような区切りの行や、「colspan=2 | ぐでたま」）はキャラではない。
      if (row.origin[nameCol] === row.origin[voiceCol]) continue;
      out.push({ raw: row[nameCol], voices: parseVoices(row[voiceCol]) });
    }
  }
  return out;
}

// ---- データへの反映 ----

const readJson = async (name) => JSON.parse(await readFile(join(OUT, name), "utf8"));
const norm = (s) => s.normalize("NFKC").replace(/[\s　・=＝]/g, "").replace(/﨑/g, "崎").replace(/髙/g, "高");
const hash = (s) => createHash("sha1").update(s).digest("hex").slice(0, 10);

// 記事からキャラと声優を読めるかだけを確かめる（データは書き換えない）: node scripts/fetch-wikipedia-games.mjs --check 記事名…
if (args.includes("--check")) {
  for (const title of args.slice(args.indexOf("--check") + 1)) {
    try {
      const text = await wikitext(title);
      const entries = [...parseDefinitionLists(text), ...parseTables(text)].filter((e) => e.voices.length);
      const sample = entries.slice(0, 6).map((e) => `${splitName(e.raw ?? "").name}=${e.voices.map((v) => v.name).join("・")}`);
      console.log(`${title}: ${entries.length} 件（${sample.join(" / ")}）`);
    } catch (error) {
      console.log(`${title}: ${error.message}`);
    }
  }
  process.exit(0);
}

const voiceActors = await readJson("voice_actors.json");
const characters = await readJson("characters.json");
const works = await readJson("works.json");
const casts = await readJson("casts.json");
const appearances = await readJson("appearances.json");
const series = await readJson("series.json").catch(() => []);

// 前回の実行で足した行を消す。ただし fetch-wikidata-images.mjs が足した画像は、同じ ID の行に引き継ぐ。
const isWp = (id) => typeof id === "string" && id.includes(":wp-");
const keptImages = new Map([...voiceActors, ...characters, ...works].filter((x) => isWp(x.id) && x.image).map((x) => [x.id, x.image]));
/** 前回の画像を sources の前に戻す（fetch-wikidata-images.mjs が書く並びと同じ）。 */
const withKeptImage = (row) => {
  const image = keptImages.get(row.id);
  if (!image) return row;
  const { sources, ...rest } = row;
  return { ...rest, image, sources };
};
const keep = (list, test) => list.filter((x) => !test(x));
const vaList = keep(voiceActors, (v) => isWp(v.id));
const gameIds = new Set(GAMES.map((g) => g.id));
const chList = keep(characters, (c) => isWp(c.id));
const wkList = keep(works, (w) => isWp(w.id));
const castList = keep(casts, (c) => c.medium === "game" || isWp(c.voiceActor) || isWp(c.character));
const appList = keep(appearances, (a) => gameIds.has(a.work) || isWp(a.work) || isWp(a.character));

const vaByName = new Map();
for (const v of vaList) {
  vaByName.set(norm(v.name), v);
  for (const a of v.aliases ?? []) if (!vaByName.has(norm(a))) vaByName.set(norm(a), v);
}
const workTitle = new Map(wkList.map((w) => [w.id, [w.title, ...(w.parts ?? [])].join(" ")]));
const chById = new Map(chList.map((c) => [c.id, c]));
/** アニメ版のキャラ（ゲームの名前を含む作品に登場する）を、名前から引けるようにする。 */
function animeCharacters(game) {
  const map = new Map();
  for (const a of appList) {
    const title = workTitle.get(a.work) ?? "";
    if (!game.match.some((m) => title.includes(m))) continue;
    const c = chById.get(a.character);
    if (!c) continue;
    for (const n of [c.name, ...(c.aliases ?? [])]) if (!map.has(norm(n))) map.set(norm(n), c);
  }
  return map;
}

const item_count = (found) => [...found.values()].reduce((n, i) => n + i.voices.length, 0);
const newVas = new Map();
const newChars = new Map();
const newCasts = [];
const newApps = [];
const report = [];
for (const game of GAMES) {
  const found = new Map();
  for (const title of game.pages) {
    const text = await wikitext(title);
    for (const entry of [...parseDefinitionLists(text), ...parseTables(text)]) {
      const { name, reading } = splitName(entry.raw ?? "");
      if (!name || name.length > 30 || !entry.voices.length) continue;
      // コラボ一覧の「A & B & C」（3 人以上のまとめ）や、作品名そのもの（「BanG Dream! Ave Mujica」）はキャラではない。
      // 「アニメ『THE IDOLM@STER』のプロデューサー」のように作品名を含む見出しも、キャラの名前ではない。
      if ((name.match(/[&＆]/g) ?? []).length >= 2 || /[『』]/.test(name) || WORK_WORDS.some((w) => name.includes(w))) continue;
      // 「ナミ & ロビン」「レホス、セルカ」のように 1 つの見出しに 2〜3 人並び、声優も同じ数だけ並ぶときは、順に 1 人ずつに分ける。
      // 声優の数が合わないとき（「ヘンリー・ジキル&ハイド」を 1 人が演じるなど）は 1 人のキャラのままにする。
      const parts = name.split(/\s*[&＆、]\s*/).filter(Boolean);
      const people =
        parts.length >= 2 && parts.length <= 3 && entry.voices.length === parts.length && !entry.voices.some((v) => v.afterArrow)
          ? parts.map((part, i) => ({ ...splitName(part), voices: [entry.voices[i]] }))
          : [{ name, reading, voices: entry.voices }];
      for (const person of people) {
        const key = norm(person.name);
        if (!found.has(key)) found.set(key, { name: person.name, reading: person.reading, voices: [], page: title });
        const item = found.get(key);
        for (const v of person.voices) if (!item.voices.some((x) => norm(x.name) === norm(v.name))) item.voices.push(v);
      }
    }
  }
  // リンクの無い名前は、その記事のどこかでリンクされている声優か、既存の声優のときだけ使う（表の別の列を拾わない）。
  const linkedNames = new Set();
  for (const item of found.values()) for (const v of item.voices) if (v.linked) linkedNames.add(norm(v.name));
  for (const item of found.values()) item.voices = item.voices.filter((v) => v.linked || linkedNames.has(norm(v.name)) || vaByName.has(norm(v.name)));
  for (const [key, item] of found) if (!item.voices.length) found.delete(key);
  const anime = animeCharacters(game);
  let merged = 0;
  let matchedVas = 0;
  for (const item of found.values()) {
    const existing = anime.get(norm(item.name));
    let chId;
    if (existing) {
      chId = existing.id;
      merged++;
      // 出典に Wikipedia の記事も足す（前回足した分は重ねない）。
      const url = pageUrl(item.page);
      existing.sources = [...(existing.sources ?? []).filter((s) => s.url !== url), { source: "wikipedia", url, fetchedAt: today }];
    } else {
      chId = `ch:wp-${hash(`${game.id}|${item.name}`)}`;
      if (!newChars.has(chId)) {
        newChars.set(chId, {
          id: chId,
          name: item.name,
          reading: item.reading,
          sources: [{ source: "wikipedia", url: pageUrl(item.page), fetchedAt: today }],
        });
      }
    }
    newApps.push({ character: chId, work: game.id, role: "SUPPORTING" });
    item.voices.forEach((voice) => {
      let va = vaByName.get(norm(voice.name));
      if (va && !isWp(va.id)) matchedVas++;
      if (!va) {
        const id = `va:wp-${hash(norm(voice.name))}`;
        va = newVas.get(id);
        if (!va) {
          va = {
            id,
            name: voice.name,
            wikipediaTitle: voice.article,
            sources: [{ source: "wikipedia", url: pageUrl(voice.article ?? item.page), fetchedAt: today }],
          };
          newVas.set(id, va);
        }
        vaByName.set(norm(voice.name), va);
      }
      // 「A → B」は交代。「→」の後ろの人だけを replacement にする。
      newCasts.push({ voiceActor: va.id, character: chId, medium: "game", work: game.id, ...(voice.afterArrow ? { kind: "replacement" } : {}) });
    });
  }
  report.push(`  ${game.title}: キャラ ${found.size}（アニメ版とまとめた ${merged}）、配役 ${item_count(found)} のうち AniList の声優に一致 ${matchedVas}`);
}

// ゲームそのものの作品ノード。
const gameWorks = GAMES.map((g) => ({
  id: g.id,
  title: g.title,
  reading: g.reading,
  format: "GAME",
  year: g.year,
  series: g.title,
  sources: g.pages.map((p) => ({ source: "wikipedia", url: pageUrl(p), fetchedAt: today })),
}));

// アニメ版とゲームをシリーズの線でつなぐ（ゲーム化・アニメ化）。
const gameSeries = [];
for (const g of GAMES) {
  for (const w of wkList) if (g.match.some((m) => workTitle.get(w.id).includes(m))) gameSeries.push({ from: g.id, to: w.id, relation: "ADAPTATION" });
}

// 同じ配役の重複を外す。
const castKey = (c) => `${c.voiceActor}|${c.character}|${c.medium}|${c.work ?? ""}`;
const castsOut = [...new Map([...castList, ...newCasts].map((c) => [castKey(c), c])).values()];
const appsOut = [...new Map([...appList, ...newApps].map((a) => [`${a.character}|${a.work}`, a])).values()];
const seriesOut = [...keep(series, (s) => gameIds.has(s.from) || gameIds.has(s.to)), ...gameSeries];

const strip = (list) => list.map((item) => Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0))));
const byId = (a, b) => (a.id < b.id ? -1 : 1);
const write = (name, list) => writeFile(join(OUT, name), `[\n${list.map((item) => JSON.stringify(item)).join(",\n")}\n]\n`);
await write("voice_actors.json", strip([...vaList, ...[...newVas.values()].map(withKeptImage)].sort(byId)));
await write("characters.json", strip([...chList, ...[...newChars.values()].map(withKeptImage)].sort(byId)));
await write("works.json", strip([...wkList, ...gameWorks.map(withKeptImage)].sort(byId)));
await write("casts.json", castsOut);
await write("appearances.json", appsOut);
await write("series.json", seriesOut);
console.log("ゲームごとの取り込み:");
console.log(report.join("\n"));
console.log(`追加: 作品 ${gameWorks.length} / キャラ ${newChars.size} / 声優 ${newVas.size}（Wikipedia 由来）/ 配役 ${newCasts.length} → ${OUT}`);
