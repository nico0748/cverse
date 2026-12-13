#!/usr/bin/env node
/**
 * AniList から人気アニメの配役を取得して、data/source/ に収集データ（docs/data-schema.md の形式）を書き出す。
 *
 *   node scripts/fetch-anilist.mjs [--works 300] [--cast-pages 2] [--va-pages 1]
 *     [--seasons 2014-2026] [--season-works 30] [--genre-works 40] [--tag-works 30] [--decade-works 60] [--out data/source]
 *
 * - 人気順にアニメを取り、作品ごとにキャラと日本語版の声優を集める。`--works` はまとめた後の作品数
 * - 人気順だけだと最近の作品や、昔の作品・子ども向け・ロボット・特撮などが薄くなるので、次の切り口でも上位を取り、
 *   同じように配役をまとめて取る（どれも 0 / 空で省略）
 *   - `--seasons 2014-2026` の各季節（冬・春・夏・秋）の人気上位 `--season-works` 本
 *   - ジャンル（`GENRES`）ごとの人気上位 `--genre-works` 本、タグ（`TAGS`）ごとの人気上位 `--tag-works` 本
 *   - 1960〜2000 年代の年代ごとの人気上位 `--decade-works` 本
 *   - AniList では人気が低く出る国民的な長寿アニメ（`PICKS`。ドラえもん・サザエさんなど）
 * - 同じ作品のシーズン違いと劇場版・OVA・特別編（続編・前作の関係でつながるもの）は 1 つの作品にまとめる。
 *   外伝・スピンオフなど続編でない関係は、別の作品のままシリーズの線でつなぐ
 * - キャラは 1 作品あたり 25 人 × `--cast-pages` ページまで（主役が先、次に人気順）
 * - そのあと、集まった声優はそのままに、各声優が演じたアニメキャラを人気の作品順に 25 作品 × `--va-pages` ページ
 *   ぶん足す（声優は増やさない。0 で省略。お気に入りが `--va-min-favourites` 未満の声優は省く）
 * - 一覧で取った作品の配役 1 ページ目は scripts/.cache/cast1/ にも置き、fix-anilist-home-works.mjs が取り直さずに使う
 * - AniList の API は 1 分あたりの回数に上限があるので、間隔を空け、上限に当たったら待ってやり直す
 * - 取得した応答は scripts/.cache/ に置き、途中で止まってもやり直せる。新しい内容に取り直すときは `--refresh`
 * - 画像は URL だけを記録する（サイトは保存せず直接参照する）。AniList の画像は各権利者のもので、
 *   再利用のライセンスは無いので `license` は null にする
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { toHiragana } from "./romaji.mjs";
import { mainVoices, PERSON, saveFirstCastPage } from "./anilist-cast.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(name);
  if (at < 0) return fallback;
  const value = args[at + 1];
  // 値を書き忘れたまま既定値で走ると、指定したつもりの設定と違うデータになる。
  if (value === undefined || value === "" || value.startsWith("--")) {
    console.error(`${name} には値を指定してください`);
    process.exit(1);
  }
  return value;
};
const WORKS = Number(option("--works", 300));
const CAST_PAGES = Number(option("--cast-pages", 2));
const VA_PAGES = Number(option("--va-pages", 1));
const VA_MIN_FAVOURITES = Number(option("--va-min-favourites", 0));
const SEASON_RANGE = option("--seasons", "");
const SEASON_WORKS = Number(option("--season-works", 30));
const GENRE_WORKS = Number(option("--genre-works", 0));
const TAG_WORKS = Number(option("--tag-works", 0));
const DECADE_WORKS = Number(option("--decade-works", 0));
const OUT = option("--out", join(here, "..", "data", "source"));
// 数でない値を渡されたまま進むと、何も取得せずに空のデータで上書きしてしまう。
for (const [name, value, min] of [
  ["--works", WORKS, 1],
  ["--cast-pages", CAST_PAGES, 1],
  ["--va-pages", VA_PAGES, 0],
  ["--season-works", SEASON_WORKS, 0],
  ["--genre-works", GENRE_WORKS, 0],
  ["--tag-works", TAG_WORKS, 0],
  ["--decade-works", DECADE_WORKS, 0],
  ["--va-min-favourites", VA_MIN_FAVOURITES, 0],
]) {
  if (!Number.isSafeInteger(value) || value < min) {
    console.error(`${name} には ${min} 以上の整数を指定してください`);
    process.exit(1);
  }
}
const seasonYears = SEASON_RANGE.match(/^(\d{4})(?:-(\d{4}))?$/);
if (SEASON_RANGE && !seasonYears) {
  console.error("--seasons は 2014-2026 のように書いてください");
  process.exit(1);
}
const REFRESH = args.includes("--refresh");
const CACHE = join(here, ".cache");
const API = "https://graphql.anilist.co";
const today = new Date().toISOString().slice(0, 10);

// 配役の形は anilist-cast.mjs の FIRST_CAST_QUERY と同じにする（1 ページ目を fix-anilist-home-works.mjs で使い回すため）。
const CHARACTERS = `
  pageInfo { hasNextPage }
  edges {
    role
    node { ${PERSON} }
    voiceActorRoles(language: JAPANESE) { roleNotes voiceActor { ${PERSON} } }
  }`;

const LIST_QUERY = `query ($page: Int) {
  Page(page: $page, perPage: 10) {
    pageInfo { hasNextPage }
    media(type: ANIME, sort: POPULARITY_DESC, countryOfOrigin: "JP", isAdult: false) {
      id format popularity siteUrl
      title { native romaji english }
      startDate { year }
      coverImage { large }
      relations { edges { relationType node { id type } } }
      characters(page: 1, perPage: 25, sort: [ROLE, FAVOURITES_DESC]) {${CHARACTERS}
      }
    }
  }
}`;

/** 切り口（季節・ジャンル・タグ・年代・指定の作品）ごとの人気上位。`filter` は media の引数（例: `genre: "Mecha"`）。 */
const SLICE_QUERY = (filter) => `query ($page: Int) {
  Page(page: $page, perPage: 10) {
    pageInfo { hasNextPage }
    media(type: ANIME, sort: POPULARITY_DESC, countryOfOrigin: "JP", isAdult: false, format_in: [TV, TV_SHORT, ONA, MOVIE], ${filter}) {
      id format popularity siteUrl
      title { native romaji english }
      startDate { year }
      coverImage { large }
      relations { edges { relationType node { id type } } }
      characters(page: 1, perPage: 25, sort: [ROLE, FAVOURITES_DESC]) {${CHARACTERS}
      }
    }
  }
}`;

/** 切り口のジャンル。Ecchi は種類を広げる助けにならないので入れない。 */
const GENRES = ["Action", "Adventure", "Comedy", "Drama", "Fantasy", "Horror", "Mahou Shoujo", "Mecha", "Music", "Mystery", "Psychological", "Romance", "Sci-Fi", "Slice of Life", "Sports", "Supernatural", "Thriller"];
/** 切り口のタグ。人気順では埋もれがちな種類（子ども向け・アイドル・ロボット・特撮・時代もの・料理・カードゲームなど）。 */
const TAGS = ["Kids", "Idol", "Iyashikei", "Isekai", "Super Robot", "Real Robot", "Tokusatsu", "Historical", "Military", "Space Opera", "Detective", "Food", "Card Battle", "Video Games", "Shoujo", "Josei", "Family Life"];
/** AniList では人気が低く出る、国民的な長寿アニメ（AniList の ID）。 */
const PICKS = [
  2471, // ドラえもん（1979）
  8687, // ドラえもん（2005）
  966, // クレヨンしんちゃん
  951, // ちびまる子ちゃん
  2406, // サザエさん
  1960, // それいけ!アンパンマン
  1199, // 忍たま乱太郎
  4459, // おじゃる丸
  6509, // キテレツ大百科
  3545, // こちら葛飾区亀有公園前派出所
  100978, // ゲゲゲの鬼太郎（2018）
  19157, // 妖怪ウォッチ
  516, // ケロロ軍曹
  6900, // たまごっち!
  1685, // デュエル・マスターズ
  9768, // しましまとらのしまじろう
];

const MEDIA = `id type format popularity siteUrl isAdult countryOfOrigin
      title { native romaji english }
      startDate { year }
      coverImage { large }
      relations { edges { relationType node { id type } } }`;

/** 配役の続きのページを、作品ごとに別名を付けて 1 回の問い合わせにまとめる（1 作品あたりの複雑さ約 31、上限 500）。 */
const CAST_QUERY = (ids, page) => `{${ids
  .map((id) => `m${id}: Media(id: ${id}) { characters(page: ${page}, perPage: 25, sort: [ROLE, FAVOURITES_DESC]) {${CHARACTERS} } }`)
  .join("\n")}}`;
const CAST_BATCH = 15;
/** 声優の出演作を、声優ごとに別名を付けてまとめる（1 人あたりの複雑さ 40、上限 500）。 */
const STAFF_BATCH_QUERY = (ids, page) => `{${ids
  .map(
    (id) => `s${id}: Staff(id: ${id}) {
    characterMedia(page: ${page}, perPage: 25, sort: POPULARITY_DESC) {
      pageInfo { hasNextPage }
      edges {
        characterRole
        node { ${MEDIA} }
        characters { id name { native full first last alternative } image { large } favourites siteUrl }
      }
    }
  }`,
  )
  .join("\n")}}`;
const STAFF_BATCH = 12;
/** まとめた問い合わせが 404 のとき（消えたものが 1 件でも含まれる）、1 件ずつ取り直して、取れたものだけ合わせる。 */
async function oneByOne(ids, query) {
  const out = {};
  for (const id of ids) Object.assign(out, (await call(query([id]), {})) ?? {});
  return out;
}
const chunk = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let lastCall = 0;

/** API を 1 回呼ぶ。応答は問い合わせの内容ごとにキャッシュする。 */
async function call(query, variables) {
  const key = createHash("sha1").update(query + JSON.stringify(variables)).digest("hex").slice(0, 16);
  const file = join(CACHE, `${key}.json`);
  if (!REFRESH) {
    try {
      return JSON.parse(await readFile(file, "utf8"));
    } catch {
      // キャッシュに無ければ取りに行く。
    }
  }
  for (let attempt = 1; attempt <= 6; attempt++) {
    // 1 分 30 回の上限に収まるよう、2.2 秒は空ける。
    await sleep(Math.max(0, lastCall + 2200 - Date.now()));
    lastCall = Date.now();
    let response;
    try {
      response = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ query, variables }),
      });
    } catch (error) {
      console.warn(`  通信に失敗（${attempt} 回目）: ${error.message}`);
      await sleep(5000 * attempt);
      continue;
    }
    if (response.status === 429) {
      const wait = Number(response.headers.get("retry-after") ?? 60) + 1;
      console.warn(`  回数の上限に当たったので ${wait} 秒待ちます`);
      await sleep(wait * 1000);
      continue;
    }
    const body = await response.json().catch(() => null);
    // 消えた作品・声優を含む問い合わせは 404 になる。呼び出し側で 1 件ずつ取り直す。
    if (response.status === 404) return null;
    // GraphQL は、エラーがあっても一部のデータを返すことがある。欠けた応答をキャッシュして使い回さない。
    if (!response.ok || !body?.data || body.errors?.length) {
      console.warn(`  応答が不正（${response.status}、${attempt} 回目）`);
      await sleep(5000 * attempt);
      continue;
    }
    await mkdir(CACHE, { recursive: true });
    await writeFile(file, JSON.stringify(body.data));
    return body.data;
  }
  throw new Error("AniList から取得できませんでした");
}

const FORMATS = new Set(["TV", "TV_SHORT", "MOVIE", "OVA", "ONA", "SPECIAL"]);
const RELATIONS = new Set(["SEQUEL", "PREQUEL", "SIDE_STORY", "SPIN_OFF", "ALTERNATIVE"]);
/** 1 つのシリーズにまとめる形態。続編・前作でつながる劇場版・OVA・特別編も本編と同じ作品として扱う。 */
const SEASONAL = new Set(["TV", "TV_SHORT", "ONA", "OVA", "SPECIAL", "MOVIE"]);
/** シーズンのつながりとみなす関係。 */
const CHAIN = new Set(["SEQUEL", "PREQUEL"]);
const ROLE_RANK = { MAIN: 3, SUPPORTING: 2, BACKGROUND: 1 };
const isKana = (s) => /^[぀-ヿ・ー\s・＝=]+$/.test(s);
const clean = (s) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "");
const image = (url, pageUrl) => (url && !/\/default\.(jpg|png)$/.test(url) ? { url, source: "anilist", pageUrl, license: null, attribution: null } : undefined);
const source = (url) => [{ source: "anilist", url, fetchedAt: today }];

/** 人名の読み。かなの名前はそのまま、漢字の名前はローマ字（姓・名）から起こす。 */
function personReading(name) {
  const native = clean(name.native);
  if (native && isKana(native)) return native;
  // 姓と名は別々にかなへ直す（つなげてから直すと「Shin」+「Yuuki」が「しにゅうき」になる）。
  const parts = [name.last, name.first].map(clean).filter(Boolean);
  const kana = (parts.length ? parts : [clean(name.full)]).map(toHiragana);
  return kana.every(Boolean) ? kana.join("") : undefined;
}

const works = new Map();
const characters = new Map();
const voiceActors = new Map();
/** キャラ → 作品 → その作品での声優。 */
const voicedIn = new Map();
/** 「ナレーター」のように、作品をまたいで同じ人物ではない役。入れると無関係な声優どうしがつながってしまう。 */
const GENERIC = /^(ナレーター|ナレーション|語り|語り手|その他声|その他の声|Narrator|Narration|Sonohokasei)$/i;
const appearances = new Map();
const relations = [];

function addCast(work, edges) {
  for (const edge of edges ?? []) {
    const c = edge.node;
    if (!c?.id) continue;
    const chId = `ch:al-${c.id}`;
    if (GENERIC.test(clean(c.name.native)) || GENERIC.test(clean(c.name.full))) continue;
    if (!characters.has(chId)) {
      const name = clean(c.name.native) || clean(c.name.full);
      if (!name) continue;
      characters.set(chId, {
        id: chId,
        name,
        reading: personReading(c.name),
        nameEn: clean(c.name.full) || undefined,
        aliases: (c.name.alternative ?? []).map(clean).filter((a) => a && a.length <= 40).slice(0, 6),
        anilistId: c.id,
        favourites: c.favourites ?? 0,
        image: image(c.image?.large, c.siteUrl),
        sources: source(c.siteUrl),
      });
    }
    const role = ["MAIN", "SUPPORTING", "BACKGROUND"].includes(edge.role) ? edge.role : "BACKGROUND";
    const key = `${chId}|${work.id}`;
    // 声の無い登場（日本語の声優が空。例: 僕は友達が少ないの五更瑠璃）は入れない。相関図では声優を介して線を引くので、
    // 入れると声を当てていない作品にキャラがつながってしまう。
    // 一覧の配役は voiceActorRoles（幼少期の声は、ほかに声優がいれば外す）。声優の出演作から足すときは voiceActors。
    const vas = edge.voiceActors ?? mainVoices(edge);
    const voiced = vas.some((v) => v?.id);
    if (voiced && !appearances.has(key)) appearances.set(key, { character: chId, work: work.id, role });
    for (const v of vas) {
      if (!v?.id) continue;
      const vaId = `va:al-${v.id}`;
      if (!voiceActors.has(vaId)) {
        const name = clean(v.name.native) || clean(v.name.full);
        if (!name) continue;
        voiceActors.set(vaId, {
          id: vaId,
          name,
          reading: personReading(v.name),
          nameEn: clean(v.name.full) || undefined,
          anilistId: v.id,
          favourites: v.favourites ?? 0,
          image: image(v.image?.large, v.siteUrl),
          sources: source(v.siteUrl),
        });
      }
      if (!voicedIn.has(chId)) voicedIn.set(chId, new Map());
      const byWork = voicedIn.get(chId);
      if (!byWork.has(work.id)) byWork.set(work.id, new Set());
      byWork.get(work.id).add(vaId);
    }
  }
}

// ---- シーズンのまとめ ----
// 続編・前作の関係で union-find する。間に取得していない作品（人気が足りない第 2 期や劇場版）が
// 挟まっていても、その ID を介してつながるようにする。
const parent = new Map();
const find = (id) => {
  let root = id;
  while (parent.has(root) && parent.get(root) !== root) root = parent.get(root);
  let cur = id;
  while (cur !== root) {
    const next = parent.get(cur) ?? root;
    parent.set(cur, root);
    cur = next;
  }
  return root;
};
const union = (a, b) => {
  const ra = find(a);
  const rb = find(b);
  if (ra !== rb) parent.set(rb < ra ? ra : rb, rb < ra ? rb : ra);
};
/** 作品 → まとめた先の作品 ID。シーズンでない作品は自分自身。 */
function groupOf(work) {
  return SEASONAL.has(work.format) ? `group:${find(work.id)}` : work.id;
}
const groupCount = () => new Set([...works.values()].map(groupOf)).size;

/** 区切り（空白・記号）で終わる共通の頭。シーズン名を外したシリーズ名に使う。 */
const SEPARATOR = /[\s～~〜?？!！:：\-–―・/（(「『【\[]/u;
const TRIM = /[\s～~〜:：\-–―・/（(「『【\[]+$/u;
function commonTitle(titles) {
  const list = titles.map((t) => Array.from(t));
  if (list.length < 2) return titles[0] ?? "";
  let n = 0;
  while (list.every((t) => n < t.length && t[n] === list[0][n])) n++;
  // 語の途中で切れていないか（どのタイトルも、頭の直後が終わりか区切り）。切れていれば、手前の区切りまで戻す。
  // 例: 「メジャー (第1シリーズ)」「メジャー (第2シリーズ)」→「メジャー」
  for (let len = n; len >= 2; len--) {
    const head = list[0].slice(0, len).join("").replace(TRIM, "");
    const size = Array.from(head).length;
    if (size < 2) return "";
    const whole = list.every((t) => {
      const rest = t.slice(size).join("");
      return rest === "" || SEPARATOR.test(rest[0]);
    });
    if (whole) return head;
  }
  return "";
}

/** AniList の作品を 1 本登録する（すでにあればそれを返す）。対象外の形態やタイトルの無いものは null。 */
function addWork(m) {
  const id = `wk:al-${m.id}`;
  if (works.has(id)) return works.get(id);
  if (!FORMATS.has(m.format)) return null;
  const title = clean(m.title.native) || clean(m.title.romaji);
  if (!title) return null;
  const work = {
    id,
    title,
    reading: toHiragana(clean(m.title.romaji)) || undefined,
    titleEn: clean(m.title.english) || clean(m.title.romaji) || undefined,
    romaji: clean(m.title.romaji) || undefined,
    format: m.format,
    year: m.startDate?.year ?? undefined,
    anilistId: m.id,
    popularity: m.popularity ?? 0,
    image: image(m.coverImage?.large, m.siteUrl),
    sources: source(m.siteUrl),
  };
  works.set(id, work);
  for (const r of m.relations?.edges ?? []) {
    if (r.node?.type !== "ANIME") continue;
    const to = `wk:al-${r.node.id}`;
    if (RELATIONS.has(r.relationType)) relations.push({ from: id, to, relation: r.relationType });
    if (CHAIN.has(r.relationType)) union(id, to);
  }
  return work;
}

/** 配役をまとめて取った作品（AniList の ID）。同じ作品を複数の切り口で引いても、配役は 1 回だけ足す。 */
const deep = new Set();
const pending = [];
const firstPages = [];
/** 一覧で取った作品を登録し、配役の 1 ページ目を足す。続きがあれば後でまとめて取る。 */
function takeMedia(m) {
  if (!FORMATS.has(m.format) || deep.has(m.id)) return;
  const work = addWork(m);
  if (!work) return;
  deep.add(m.id);
  addCast(work, m.characters?.edges);
  firstPages.push(saveFirstCastPage(m.id, m.characters?.edges ?? []));
  if (m.characters?.pageInfo?.hasNextPage) pending.push({ work, id: m.id });
}

console.log(`人気順に、まとめた後で ${WORKS} 本になるまで作品を取得します`);
for (let page = 1; groupCount() < WORKS; page++) {
  const data = await call(LIST_QUERY, { page });
  for (const m of data.Page.media) {
    if (groupCount() >= WORKS) break;
    takeMedia(m);
  }
  if (page % 10 === 0) console.log(`  作品 ${groupCount()} / ${WORKS}（シーズンをまとめる前は ${works.size}）`);
  if (!data.Page.pageInfo.hasNextPage) break;
}

/** 切り口ごとの人気上位 `count` 本を取る。 */
async function takeSlice(label, filter, count) {
  if (count <= 0) return;
  const before = deep.size;
  let seen = 0;
  for (let page = 1; seen < count; page++) {
    const data = await call(SLICE_QUERY(filter), { page });
    for (const m of data.Page.media) {
      if (seen >= count) break;
      seen++;
      takeMedia(m);
    }
    if (!data.Page.pageInfo.hasNextPage) break;
  }
  console.log(`  ${label}: 新しく ${deep.size - before} 本`);
}

const SEASONS = ["WINTER", "SPRING", "SUMMER", "FALL"];
if (seasonYears) {
  const [from, to] = [Number(seasonYears[1]), Number(seasonYears[2] ?? seasonYears[1])];
  console.log(`${from}〜${to} 年の季節ごとに人気上位 ${SEASON_WORKS} 本を取得します`);
  for (let year = to; year >= from; year--) for (const season of SEASONS) await takeSlice(`${year} ${season}`, `season: ${season}, seasonYear: ${year}`, SEASON_WORKS);
}
if (GENRE_WORKS > 0) console.log(`ジャンルごとに人気上位 ${GENRE_WORKS} 本を取得します`);
for (const genre of GENRES) await takeSlice(genre, `genre: ${JSON.stringify(genre)}`, GENRE_WORKS);
if (TAG_WORKS > 0) console.log(`タグごとに人気上位 ${TAG_WORKS} 本を取得します`);
for (const tag of TAGS) await takeSlice(tag, `tag: ${JSON.stringify(tag)}`, TAG_WORKS);
if (DECADE_WORKS > 0) {
  console.log(`年代ごとに人気上位 ${DECADE_WORKS} 本を取得します`);
  for (let decade = 1960; decade <= 2000; decade += 10) await takeSlice(`${decade} 年代`, `startDate_greater: ${decade * 10000}, startDate_lesser: ${(decade + 10) * 10000}`, DECADE_WORKS);
}
await takeSlice("国民的な長寿アニメ", `id_in: [${PICKS.join(", ")}]`, PICKS.length);
await Promise.all(firstPages);
console.log(`配役をまとめて取る作品: ${deep.size} 本（まとめた後 ${groupCount()} 本）`);

console.log(`配役の続きを取得します（${pending.length} 作品、最大 ${CAST_PAGES} ページ）`);
let open = pending;
for (let page = 2; page <= CAST_PAGES && open.length; page++) {
  const next = [];
  for (const [i, batch] of chunk(open, CAST_BATCH).entries()) {
    const data = (await call(CAST_QUERY(batch.map((p) => p.id), page), {})) ?? (await oneByOne(batch.map((p) => p.id), (ids) => CAST_QUERY(ids, page)));
    for (const p of batch) {
      const chars = data?.[`m${p.id}`]?.characters;
      addCast(p.work, chars?.edges);
      if (chars?.pageInfo?.hasNextPage) next.push(p);
    }
    if ((i + 1) % 25 === 0) console.log(`  ${page} ページ目: ${Math.min((i + 1) * CAST_BATCH, open.length)} / ${open.length}`);
  }
  open = next;
}

// 声優はそのままに、各声優が演じたほかのアニメキャラを足す。新しい作品には、その声優のキャラだけが入る。
// お気に入りの少ない声優（端役が中心）の出演作は、ほかの声優の出演作とほぼ重なるので、`--va-min-favourites` で省ける。
const fixed = [...voiceActors.values()].filter((va) => va.favourites >= VA_MIN_FAVOURITES);
if (VA_PAGES > 0) console.log(`声優ごとの出演作を取得します（${fixed.length} / ${voiceActors.size} 人、最大 ${VA_PAGES} ページ）`);
const before = characters.size;
let staffOpen = VA_PAGES > 0 ? fixed.map((va) => va.anilistId) : [];
for (let page = 1; page <= VA_PAGES && staffOpen.length; page++) {
  const next = [];
  for (const [i, batch] of chunk(staffOpen, STAFF_BATCH).entries()) {
    const data = (await call(STAFF_BATCH_QUERY(batch, page), {})) ?? (await oneByOne(batch, (ids) => STAFF_BATCH_QUERY(ids, page)));
    for (const staffId of batch) {
      const media = data?.[`s${staffId}`]?.characterMedia;
      for (const edge of media?.edges ?? []) {
        const m = edge.node;
        if (!m || m.type !== "ANIME" || m.isAdult || m.countryOfOrigin !== "JP") continue;
        const work = addWork(m);
        if (!work) continue;
        addCast(
          work,
          (edge.characters ?? []).map((node) => ({ role: edge.characterRole, node, voiceActors: [{ id: staffId }] })),
        );
      }
      if (media?.pageInfo?.hasNextPage) next.push(staffId);
    }
    if ((i + 1) % 25 === 0) console.log(`  ${page} ページ目: ${Math.min((i + 1) * STAFF_BATCH, staffOpen.length)} / ${staffOpen.length}（キャラ +${characters.size - before}）`);
  }
  staffOpen = next;
}

// シーズンをまとめる。代表は一番早い（同じ年なら AniList の ID が小さい）シーズン。
const members = new Map();
for (const work of works.values()) {
  const g = groupOf(work);
  if (!members.has(g)) members.set(g, []);
  members.get(g).push(work);
}
const mergedId = new Map();
const merged = new Map();
for (const list of members.values()) {
  list.sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999) || a.anilistId - b.anilistId);
  const first = list[0];
  for (const w of list) mergedId.set(w.id, first.id);
  if (list.length === 1) {
    merged.set(first.id, first);
    continue;
  }
  const title = commonTitle(list.map((w) => w.title)) || first.title;
  const romaji = commonTitle(list.map((w) => w.romaji ?? ""));
  merged.set(first.id, {
    ...first,
    title,
    reading: (romaji && toHiragana(romaji)) || first.reading,
    titleEn: commonTitle(list.map((w) => w.titleEn ?? "")) || first.titleEn,
    format: list.find((w) => w.format === "TV")?.format ?? first.format,
    series: title,
    parts: list.map((w) => w.title),
    popularity: Math.max(...list.map((w) => w.popularity)),
    sources: list.flatMap((w) => w.sources),
  });
}
const biggest = [...merged.values()].filter((w) => w.parts).sort((a, b) => b.parts.length - a.parts.length);
console.log(`シーズンをまとめました: ${works.size} 本 → ${merged.size} 本（まとめた作品 ${biggest.length}）`);
for (const w of biggest.slice(0, 12)) console.log(`  ${w.title} ← ${w.parts.join(" / ")}`);
works.clear();
for (const [id, w] of merged) works.set(id, w);
// 登場と配役の作品をまとめた先へ付け替える。役の重さは一番重いシーズンのものを使う。
const regrouped = new Map();
for (const a of appearances.values()) {
  const work = mergedId.get(a.work) ?? a.work;
  const key = `${a.character}|${work}`;
  const prev = regrouped.get(key);
  if (!prev || ROLE_RANK[a.role] > ROLE_RANK[prev.role]) regrouped.set(key, { ...a, work });
}
appearances.clear();
for (const [k, a] of regrouped) appearances.set(k, a);
for (const byWork of voicedIn.values()) {
  for (const [workId, set] of [...byWork]) {
    const to = mergedId.get(workId) ?? workId;
    if (to === workId) continue;
    byWork.delete(workId);
    if (!byWork.has(to)) byWork.set(to, new Set());
    for (const v of set) byWork.get(to).add(v);
  }
}
for (const r of relations) {
  r.from = mergedId.get(r.from) ?? r.from;
  r.to = mergedId.get(r.to) ?? r.to;
}

// 配役の行を作る。どの作品でも同じ声優なら、作品を添えずに 1 行にまとめる。
// 作品によって声優が違うキャラ（交代など）は、作品ごとに行を分ける。
const casts = [];
for (const [chId, byWork] of voicedIn) {
  const sets = [...byWork.values()].map((set) => [...set].sort().join(","));
  if (sets.every((s) => s === sets[0])) {
    for (const vaId of [...byWork.values()][0]) casts.push({ voiceActor: vaId, character: chId, medium: "anime" });
  } else {
    for (const [workId, set] of byWork) for (const vaId of set) casts.push({ voiceActor: vaId, character: chId, medium: "anime", work: workId });
  }
}
// 声優のいないキャラは相関図でつながらないので外す。
const voiced = new Set(casts.map((c) => c.character));
for (const id of [...characters.keys()]) if (!voiced.has(id)) characters.delete(id);
const keptAppearances = [...appearances.values()].filter((a) => characters.has(a.character));
// 登場するキャラが 1 人もいない作品（声優の出演作で、役がナレーターだけだったものなど）は外す。
const appearing = new Set(keptAppearances.map((a) => a.work));
for (const id of [...works.keys()]) if (!appearing.has(id)) works.delete(id);
// シリーズの線は、両方の作品が入っているものだけ。向きが逆の重複は 1 本にする。
const seen = new Set();
const series = relations.filter((r) => {
  if (!works.has(r.from) || !works.has(r.to) || r.from === r.to) return false;
  const key = [r.from, r.to].sort().join("|");
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
});

const strip = (list) => list.map((item) => Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0))));
const byId = (a, b) => (a.id < b.id ? -1 : 1);
await mkdir(OUT, { recursive: true });
const write = (name, list) => writeFile(join(OUT, name), `[\n${list.map((item) => JSON.stringify(item)).join(",\n")}\n]\n`);
await write("voice_actors.json", strip([...voiceActors.values()].sort(byId)));
await write("characters.json", strip([...characters.values()].sort(byId)));
await write("works.json", strip([...works.values()].map(({ romaji, ...w }) => w).sort(byId)));
await write("casts.json", casts.filter((c) => characters.has(c.character)));
await write("appearances.json", keptAppearances);
await write("series.json", series);
console.log(`書き出し: 声優 ${voiceActors.size} / キャラ ${characters.size} / 作品 ${works.size} / 配役 ${casts.length} / 登場 ${keptAppearances.length} / シリーズ ${series.length} → ${OUT}`);
