#!/usr/bin/env node
/**
 * クオリティ基準準拠 記事自動生成スクリプト
 *
 * 品質基準:
 * - 感情的共感から始まる冒頭（ユーザーの状況を描写）
 * - 結論直下に無料診断CTA（登録不要・/try）を設置
 * - 断定的な専門家語尾（条文番号付き）
 * - 記事中盤にも追加CTA
 * - 「今すぐできること」で締める
 */

import Anthropic from '@anthropic-ai/sdk'
import { Octokit } from '@octokit/rest'
import { readdirSync, readFileSync, writeFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..')

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
const octokit = new Octokit({ auth: process.env.GITHUB_TOKEN })
const [owner, repo] = (process.env.GITHUB_REPOSITORY ?? 'tukki-koh/freelance-articles').split('/')

// ================================================================
// 記事テーマプール（5クラスター × 複数テーマ）
// 既存記事と重複しないよう管理
// ================================================================
const ARTICLE_THEMES = [
  // クラスター①：自分に関係あるか不安
  {
    cluster: 'applicable',
    title: '個人事業主とフリーランスの違い｜フリーランス新法の適用はどちらか',
    keywords: ['個人事業主', 'フリーランス', '新法', '適用'],
  },
  {
    cluster: 'applicable',
    title: '副業フリーランスにもフリーランス新法は適用される？会社員×副業の法律解説',
    keywords: ['副業', 'フリーランス新法', '会社員', '適用'],
  },
  {
    cluster: 'applicable',
    title: '一人法人（マイクロ法人）へのフリーランス新法の適用範囲を徹底解説',
    keywords: ['一人法人', 'マイクロ法人', 'フリーランス新法'],
  },
  // クラスター②：契約書の条項が怖い
  {
    cluster: 'contract',
    title: '「秘密保持契約（NDA）」でフリーランスが注意すべき5つの危険条項',
    keywords: ['秘密保持契約', 'NDA', 'フリーランス', '危険条項'],
  },
  {
    cluster: 'contract',
    title: '業務委託契約書の「検収条項」完全解説｜不利な文言と安全な修正案',
    keywords: ['検収', '業務委託契約', '条項', 'フリーランス'],
  },
  {
    cluster: 'contract',
    title: 'フリーランスの「競業避止義務」条項は有効か？法的判断基準と対処法',
    keywords: ['競業避止義務', 'フリーランス', '契約書'],
  },
  // クラスター③：お金のトラブル
  {
    cluster: 'payment',
    title: '業務委託の「報酬減額」は違法？フリーランス新法・下請法での対処法',
    keywords: ['報酬減額', '業務委託', 'フリーランス新法', '下請法'],
  },
  {
    cluster: 'payment',
    title: 'フリーランスが「検収拒否」された場合の対処法｜法的根拠と請求手順',
    keywords: ['検収拒否', 'フリーランス', '対処法'],
  },
  {
    cluster: 'payment',
    title: '遅延損害金の計算方法と請求手順｜フリーランスが知るべき年14.6%の下請法ルール',
    keywords: ['遅延損害金', '下請法', 'フリーランス', '年14.6%'],
  },
  // クラスター④：発注側の不安
  {
    cluster: 'ordering',
    title: 'フリーランスへの発注書の書き方｜フリーランス新法第3条に対応した必須テンプレート',
    keywords: ['発注書', 'フリーランス新法', '書面交付義務', 'テンプレート'],
  },
  {
    cluster: 'ordering',
    title: 'スタートアップのフリーランス活用で気をつけるべき法令違反リスク5選',
    keywords: ['スタートアップ', 'フリーランス', '法令違反', '発注'],
  },
  // クラスター⑤：法律を理解したい
  {
    cluster: 'knowledge',
    title: 'フリーランス新法「第5条禁止行為」全7項目をわかりやすく解説',
    keywords: ['フリーランス新法', '第5条', '禁止行為', '解説'],
  },
  {
    cluster: 'knowledge',
    title: '下請法の「3条書面」とは？必須記載事項と書き方を具体例で解説',
    keywords: ['下請法', '3条書面', '書面交付', '必須記載事項'],
  },
  {
    cluster: 'knowledge',
    title: 'フリーランス新法「第16条」解説｜中途解除・不更新の30日前予告義務とは',
    keywords: ['フリーランス新法', '第16条', '中途解除', '30日前'],
  },
]

// ================================================================
// 既存記事ファイルを取得してテーマの重複チェック
// ================================================================
function getExistingArticles() {
  return readdirSync(ROOT)
    .filter(f => /^\d+_[\w-]+\.md$/.test(f))
    .sort()
}

function getNextFileNumber(existingFiles) {
  const numbers = existingFiles
    .map(f => parseInt(f.match(/^(\d+)_/)?.[1] ?? '0'))
    .filter(n => n > 0)
  return Math.max(...numbers, 0) + 1
}

function selectTheme(existingFiles) {
  const existingTitles = existingFiles.map(f => {
    try {
      const content = readFileSync(join(ROOT, f), 'utf8')
      return content.match(/^#\s+(.+)$/m)?.[1] ?? ''
    } catch { return '' }
  })

  // 既存記事と重複しないテーマを選択
  const available = ARTICLE_THEMES.filter(theme =>
    !existingTitles.some(title =>
      theme.keywords.some(kw => title.includes(kw))
    )
  )

  // テーマを使い切ったときに ARTICLE_THEMES[0] を返すと、毎週まったく同じ記事を
  // 作り続けてしまう（実際に7週連続で同一タイトルの記事が公開された）。
  // 使い切った場合は固定プールに戻らず、新しいテーマを作らせる。
  if (available.length === 0) return null

  // クラスターをローテーションして偏りをなくす
  const clusterCounts = {}
  existingFiles.slice(-5).forEach(f => {
    const content = readFileSync(join(ROOT, f), 'utf8').slice(0, 200)
    ARTICLE_THEMES.forEach(t => {
      if (t.keywords.some(kw => content.includes(kw))) {
        clusterCounts[t.cluster] = (clusterCounts[t.cluster] ?? 0) + 1
      }
    })
  })

  // 最も使われていないクラスターのテーマを優先
  available.sort((a, b) =>
    (clusterCounts[a.cluster] ?? 0) - (clusterCounts[b.cluster] ?? 0)
  )

  return available[0]
}

// ================================================================
// Claude APIでクオリティ基準準拠の記事を生成
// ================================================================
async function generateArticle(theme) {
  const systemPrompt = `あなたはフリーランス新法・下請法の専門家ライターです。
フリーランスや発注担当者向けに、法律の専門知識を持ちながら読みやすい記事を書きます。

【必須品質基準】
1. 冒頭は必ずユーザーが「自分のことだ」と感じる具体的な状況描写から始める
2. 結論を出した直後（結論の2〜3行下）に必ず以下のCTAを入れる:
   > **[→ 登録不要・無料で契約書を1回AI診断する（条文番号付きで違反箇所を特定）](https://freelance-contract-checker.vercel.app/try)**
3. 語尾は必ず断定調：「〜と定められています（フリーランス新法第〇条）」「〜は違法です」「〜する義務があります」
   「〜かもしれません」「〜可能性があります」「〜と思います」は絶対に使わない
4. 記事中盤（h2の2〜3個目の後）にも必ずCTAを入れる
5. 末尾は「今すぐできること1つ」で締める（登録不要の無料診断 /try へのリンク付き）
6. 条文番号は必ず根拠として記載する（例：フリーランス新法第5条第7号）
7. テーブルは最大3列まで（スマホ対応）
8. 文字数：2000〜3000字

【CTAの文言パターン（記事の文脈に合わせて変える）】
- 「→ 登録不要・無料で契約書をAI診断する」
- 「→ 今の契約書の違反リスクを30秒で確認する」
- 「→ 無料で1回、契約書を守る（登録不要・専門知識不要）」

【視覚要素の必須ルール】
記事には以下の視覚要素を必ず1つ以上含めること：

1. **Mermaidフローチャート**（手順・判断フロー・比較に使用）
   ~~~mermaid
   flowchart TD
     A[開始] --> B{条件}
     B -->|はい| C[結果1]
     B -->|いいえ| D[結果2]
   ~~~

2. **カラーボックス**（重要情報の強調）
   <div class="info-box">💡 <strong>ポイント</strong><br>ここに重要な情報</div>
   <div class="warn-box">⚠️ <strong>注意</strong><br>ここに注意事項</div>
   <div class="danger-box">🚨 <strong>違反リスク</strong><br>ここに違反情報</div>
   <div class="check-box">✅ <strong>チェックポイント</strong><br>ここに確認事項</div>
   <div class="summary-box">📋 <strong>まとめ</strong><br>ここにまとめ</div>

3. **わかりやすい表**（比較・一覧に使用、最大3列）

【記事の構造】
# タイトル
**メタディスクリプション：** （120文字以内）

---
## 共感の冒頭（ユーザーの状況描写）
## 結論（断定）
> CTA（結論直下）
## 詳細解説（h2×3〜4個、各自に条文番号＋視覚要素）
> CTA（中盤）
## 今すぐできること
> CTA（末尾）`

  const userPrompt = `以下のテーマで記事を書いてください。

テーマ：${theme.title}
クラスター：${theme.cluster}
関連キーワード：${theme.keywords.join('、')}

品質基準を全て守り、フリーランス新法・下請法の条文番号を根拠として使いながら、
読者が「自分の問題が解決された」と感じ、かつ診断ツールへの購買意欲が湧く記事を書いてください。`

  // Sonnet 5 は既定で思考ブロックを返すため content[0] が本文とは限らない。
  // text ブロックだけを連結する。max_tokens は思考分も含めて消費される。
  const message = await anthropic.messages.create({
    model: 'claude-sonnet-5',
    max_tokens: 16000,
    output_config: { effort: 'medium' },
    messages: [{ role: 'user', content: userPrompt }],
    system: systemPrompt,
  })

  const text = message.content.filter(b => b.type === 'text').map(b => b.text).join('').trim()
  if (!text) {
    throw new Error(`本文が空でした (stop_reason=${message.stop_reason})`)
  }
  return text
}

// ================================================================
// 固定テーマを使い切ったときに、新しいテーマを作らせる
// ================================================================
async function inventTheme(existingFiles) {
  const titles = existingFiles.map(f => {
    try { return readFileSync(join(ROOT, f), 'utf8').match(/^#\s+(.+)$/m)?.[1] ?? '' }
    catch { return '' }
  }).filter(Boolean)

  const prompt = `あなたはフリーランス向け契約書リスク診断サービスのSEO担当です。
既に次の記事を公開済みです。これらと内容が重ならない、新しい記事テーマを1つ考えてください。

公開済みの記事タイトル：
${titles.map(t => `- ${t}`).join('\n')}

条件：
- 検索している読者は「契約書・報酬・取引条件に不安のあるフリーランス本人」
- 実際に検索されそうな具体的な悩みを扱う（抽象的なテーマは不可）
- 上の記事と重複しない。言い回しを変えただけのものも不可。
- フリーランス新法または下請法の条文で答えられる内容にする

次の形式だけを出力してください。説明は不要です。
TITLE: <記事タイトル。40字以内>
CLUSTER: <英小文字とハイフンのみの分類名>
SLUG: <英小文字とハイフンのみ。20〜45文字。内容が分かるもの>
KEYWORDS: <関連キーワードを読点区切りで3〜5個>`

  // Sonnet 5 は思考ブロックにも max_tokens を使う。2000では思考で使い切り、
  // text ブロックが空のまま返ってきて記事生成が毎回失敗していた。
  // 余裕を持たせたうえで、空だった場合は一度だけやり直す。
  let out = ''
  let stop = ''
  for (let attempt = 1; attempt <= 2 && !out.trim(); attempt++) {
    const res = await anthropic.messages.create({
      model: 'claude-sonnet-5',
      max_tokens: 8000,
      output_config: { effort: 'low' },
      messages: [{ role: 'user', content: prompt }],
    })
    out = res.content.filter(b => b.type === 'text').map(b => b.text).join('')
    stop = res.stop_reason
    if (!out.trim()) console.log(`⚠️ テーマ案が空でした（stop_reason=${stop}）。やり直します`)
  }

  const pick = (k) => out.match(new RegExp(`${k}:\\s*(.+)`))?.[1]?.trim() ?? ''
  const slug = pick('SLUG').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 45)
  const title = pick('TITLE')
  if (!title || slug.length < 8) {
    throw new Error(`新しいテーマを作れませんでした (stop_reason=${stop}):\n${out.slice(0, 300)}`)
  }
  console.log('🆕 固定テーマを使い切ったため、新しいテーマを作成しました')
  return {
    title,
    cluster: pick('CLUSTER') || 'general',
    slug,
    keywords: pick('KEYWORDS').split(/[、,]/).map(s => s.trim()).filter(Boolean),
  }
}

// ================================================================
// ファイル名のslugを生成
// ================================================================
function titleToSlug(theme) {
  if (theme.slug) return theme.slug
  // タイトルは日本語なので、そのままslugにすると記事一覧のファイル名条件（英数字）に合わず
  // 公開されなかった。英数字だけ残し、足りなければ「クラスタ-日付」で一意なslugにする。
  const ascii = theme.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '')
  return ascii.length >= 8 ? ascii.slice(0, 50) : `${theme.cluster ?? 'article'}-${date}`
}

// ================================================================
// GitHubにコミット
// ================================================================
async function commitToGitHub(filename, content) {
  const filePath = filename
  const encodedContent = Buffer.from(content).toString('base64')

  try {
    const { data: existing } = await octokit.repos.getContent({
      owner, repo, path: filePath,
    }).catch(() => ({ data: null }))

    await octokit.repos.createOrUpdateFileContents({
      owner,
      repo,
      path: filePath,
      message: `feat: 新記事を自動生成「${filename}」`,
      content: encodedContent,
      sha: existing?.sha,
    })

    console.log(`✅ GitHubにコミット: ${filePath}`)
  } catch (err) {
    console.error('GitHub commit error:', err.message)
    throw err
  }
}

// ================================================================
// メイン処理
// ================================================================
async function main() {
  console.log('📝 記事生成を開始...')

  const existingFiles = getExistingArticles()
  const nextNumber = getNextFileNumber(existingFiles)
  const theme = selectTheme(existingFiles) ?? await inventTheme(existingFiles)

  console.log(`📌 選択テーマ: ${theme.title}`)
  console.log(`📁 記事番号: ${nextNumber}`)

  const articleContent = await generateArticle(theme)

  const slug = titleToSlug(theme)
  const filename = `${String(nextNumber).padStart(2, '0')}_${slug}.md`

  // ローカルにも保存（ローカル実行時）
  if (!process.env.GITHUB_TOKEN || process.env.LOCAL_SAVE === 'true') {
    writeFileSync(join(ROOT, filename), articleContent)
    console.log(`💾 ローカル保存: ${filename}`)
  }

  // GitHubにコミット（CI環境またはトークンあり）
  if (process.env.GITHUB_TOKEN) {
    await commitToGitHub(filename, articleContent)
  }

  console.log(`✅ 完了: ${filename}`)
  console.log(`🔗 URL: https://freelance-articles.vercel.app/articles/${slug}`)

  return { filename, slug, theme }
}

main().catch(err => {
  console.error('❌ エラー:', err)
  process.exit(1)
})
