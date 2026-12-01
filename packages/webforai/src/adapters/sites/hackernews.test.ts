import { describe, expect, it } from "vitest";

import { htmlToMarkdown } from "../../html-to-markdown";

const comment = (id: string, indent: number, user: string, body: string): string =>
	`<tr class="athing comtr" id="${id}"><td><table><tr><td class="ind" indent="${indent}"><img src="s.gif" height="1" width="${
		indent * 40
	}"></td><td class="default"><div><span class="comhead"><a href="user?id=${user}" class="hnuser">${user}</a></span></div><br><div class="comment"><div class="commtext c00">${body}</div></div></td></tr></table></td></tr>`;

const itemPage = `<html><body><center><table id="hnmain"><tr><td><table class="fatitem"><tr class="athing submission"><td class="title"><span class="titleline"><a href="https://example.com/post">A story</a></span></td></tr></table><table class="comment-tree">${comment(
	"1",
	0,
	"alice",
	"Top-level comment body.",
)}${comment("2", 1, "bob", "A reply to alice.")}${comment(
	"3",
	0,
	"carol",
	"Second top-level comment.",
)}</table></td></tr></table></center></body></html>`;

const storyRow = (
	id: string,
	rank: number,
	title: string,
	href: string,
	site: string | undefined,
	subtextHtml: string,
): string =>
	`<tr class="athing submission" id="${id}"><td align="right" valign="top" class="title"><span class="rank">${rank}.</span></td><td valign="top" class="votelinks"><a href="vote?id=${id}&amp;how=up">^</a></td><td class="title"><span class="titleline"><a href="${href}">${title}</a>${
		site
			? `<span class="sitebit comhead"> (<a href="from?site=${site}"><span class="sitestr">${site}</span></a>)</span>`
			: ""
	}</span></td></tr><tr><td colspan="2"></td><td class="subtext">${subtextHtml}</td></tr><tr class="spacer" style="height:5px"></tr>`;

const listingPage = (startRank = 1): string =>
	`<html><head><title>Hacker News</title></head><body><center><table id="hnmain"><tr id="bigbox"><td><table>${storyRow(
		"101",
		startRank,
		"First Story Title",
		"https://example.com/one",
		"example.com",
		'<span class="subline"><span class="score">412 points</span> by <a href="user?id=alice" class="hnuser">alice</a> <span class="age"><a href="item?id=101">3 hours ago</a></span> | <a href="item?id=101">128&nbsp;comments</a></span>',
	)}${storyRow(
		"102",
		startRank + 1,
		"Show HN: Fast Parser",
		"https://github.com/org/repo",
		"github.com/org",
		'<span class="subline"><span class="score">85 points</span> by <a href="user?id=bob" class="hnuser">bob</a> <span class="age"><a href="item?id=102">1 hour ago</a></span> | <a href="item?id=102">discuss</a></span>',
	)}${storyRow(
		"103",
		startRank + 2,
		"YC Startup Is Hiring Engineers",
		"https://www.ycombinator.com/companies/acme/jobs/1",
		"ycombinator.com",
		'<span class="age"><a href="item?id=103">2 days ago</a></span>',
	)}<tr><td colspan="2"></td><td class="title"><a href="?p=2" class="morelink" rel="next">More</a></td></tr></table></td></tr></table></center></body></html>`;

const newCommentsPage = `<html><head><title>New Comments | Hacker News</title></head><body><center><table id="hnmain"><tr><td><table><tr class="athing" id="9001"><td class="ind"></td><td class="default"><div><span class="comhead"><a href="user?id=dana" class="hnuser">dana</a> <span class="age"><a href="item?id=9001">2 minutes ago</a></span><span class="navs"> | <a href="item?id=5000">parent</a><span class="onstory"> | on: <a href="item?id=5000" title="Full Untruncated Story Title">Full Untruncated Story...</a></span></span></span></div><br><div class="comment"><div class="commtext c00">Stream comment text here.</div></div></td></tr><tr><td><a href="newcomments?next=9001" class="morelink">More</a></td></tr></table></td></tr></table></center></body></html>`;

const convertItem = (): string =>
	htmlToMarkdown(itemPage, { url: "https://news.ycombinator.com/item?id=1", baseUrl: "https://news.ycombinator.com/" });

describe("hackernews adapter", () => {
	it("keeps the body of top-level comments on item pages", () => {
		const markdown = convertItem();
		expect(markdown).toContain("**alice**");
		expect(markdown).toContain("Top-level comment body.");
		expect(markdown).toContain("Second top-level comment.");
	});

	it("quotes replies one level per indent", () => {
		expect(convertItem()).toMatch(/^> A reply to alice\.$/m);
	});

	it("extracts all ranked stories, metadata, comment links, and pagination on listing pages", () => {
		const markdown = htmlToMarkdown(listingPage(1), {
			url: "https://news.ycombinator.com/",
			baseUrl: "https://news.ycombinator.com/",
		});

		expect(markdown).toContain("# Hacker News");
		expect(markdown).toContain(
			"1. **[First Story Title](https://example.com/one)** (example.com) — 412 points by alice 3 hours ago · [128 comments](https://news.ycombinator.com/item?id=101)",
		);
		expect(markdown).toContain(
			"2. **[Show HN: Fast Parser](https://github.com/org/repo)** (github.com/org) — 85 points by bob 1 hour ago · [discuss](https://news.ycombinator.com/item?id=102)",
		);
		expect(markdown).toContain(
			"3. **[YC Startup Is Hiring Engineers](https://www.ycombinator.com/companies/acme/jobs/1)** (ycombinator.com) — [2 days ago](https://news.ycombinator.com/item?id=103)",
		);
		expect(markdown).toContain("[More](https://news.ycombinator.com/?p=2)");
	});

	it("preserves starting rank on paginated listing pages", () => {
		const markdown = htmlToMarkdown(listingPage(31), {
			url: "https://news.ycombinator.com/?p=2",
			baseUrl: "https://news.ycombinator.com/?p=2",
		});

		expect(markdown).toMatch(/^31\. \*\*\[First Story Title\]/m);
		expect(markdown).toMatch(/^32\. \*\*\[Show HN: Fast Parser\]/m);
	});

	it("extracts standalone comment streams (/newcomments) with untruncated story titles", () => {
		const markdown = htmlToMarkdown(newCommentsPage, {
			url: "https://news.ycombinator.com/newcomments",
			baseUrl: "https://news.ycombinator.com/newcomments",
		});

		expect(markdown).toContain("# New Comments | Hacker News");
		expect(markdown).toContain("**dana**");
		expect(markdown).toContain("[Full Untruncated Story Title](https://news.ycombinator.com/item?id=5000)");
		expect(markdown).toContain("Stream comment text here.");
		expect(markdown).toContain("[More](https://news.ycombinator.com/newcomments?next=9001)");
	});

	it("does not claim www.ycombinator.com pages", () => {
		const ycCompany =
			"<html><body><main><h1>Acme Corp</h1><p>Acme builds developer infrastructure for distributed teams.</p></main></body></html>";
		const markdown = htmlToMarkdown(ycCompany, { url: "https://www.ycombinator.com/companies/acme" });
		expect(markdown).toContain("Acme builds developer infrastructure");
	});
});
