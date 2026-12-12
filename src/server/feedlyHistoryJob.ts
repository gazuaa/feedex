import type { Env } from './types';
import { decodeHtmlEntities, stripHtmlToSummary, type ParsedArticle } from './rssParser';
import { extractOriginalPublishedAt, extractSummaryPublishedAt } from './publicationDate';
import { publicPageUrl } from './rssBuilder';
import { saveFeedArticles } from './seedService';
import { reconcile } from './feedHistory';
import { queueFeedlyHistory, runFeedlyHistory, type FeedlyEntry } from './feedlyHistory';

/** Feedly 항목 하나를 FeedEx 글로 바꾼다. 예전 가져오기 스크립트와 같은 규칙이다. */
export function feedlyEntryArticle(entry: FeedlyEntry): ParsedArticle | null {
  const alternate = entry.alternate?.find((link) => link?.href)?.href;
  const url = alternate || entry.canonicalUrl || entry.originId;
  if (!url) return null;
  // Feedly에는 링크가 없거나 공개 주소가 아닌 오래된 글이 조금 있다. 그런 글은 넣지 않는다.
  try { publicPageUrl(url); } catch { return null; }
  const title = decodeHtmlEntities(entry.title || '') || 'Untitled Article';
  const rawContent = entry.content?.content || entry.summary?.content || '';
  const summary = stripHtmlToSummary(entry.summary?.content || rawContent) || null;
  const original = extractOriginalPublishedAt(rawContent, url) || extractSummaryPublishedAt(summary, title, url);
  const stamp = entry.published || entry.crawled;
  const visual = entry.visual?.url;
  return {
    guid: entry.originId || alternate || entry.id || url,
    url,
    title,
    author: entry.author || null,
    summary,
    contentHtml: null,
    thumbnailUrl: visual && /^https?:\/\//.test(visual) ? visual : null,
    publishedAt: original || new Date(stamp || Date.now()).toISOString(),
    originalPublishedAt: original,
    dateSource: original ? 'original' : entry.published ? 'feed' : 'collected',
  };
}

/** 예약 실행에서 부른다. 새 구독을 대기열에 올리고 몇 페이지를 받는다. */
export async function backfillFromFeedly(env: Env) {
  await queueFeedlyHistory(env.DB, { ownerEmail: env.OWNER_EMAIL });
  return runFeedlyHistory(env.DB, {
    save: async (feedId, entries) => {
      const articles = entries.map(feedlyEntryArticle).filter((article): article is ParsedArticle => article !== null);
      if (!articles.length) return 0;
      // RSS guid와 Feedly originId가 달라도 주소가 같으면 같은 글로 본다. 읽음·저장 상태는 건드리지 않는다.
      const { articles: fresh } = await reconcile(env, feedId, articles);
      const saved = await saveFeedArticles(env.DB, feedId, fresh);
      return saved.insertedCount;
    },
  });
}
