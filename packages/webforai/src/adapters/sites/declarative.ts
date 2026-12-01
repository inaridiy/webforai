/**
 * Selector-driven site adapters.
 *
 * Every selector here was verified against a real capture of the site rather than recalled, and
 * each spec carries a fingerprint where one exists so that self-hosted instances of the same
 * platform are covered too, not just the flagship domain.
 */

import type { Nodes as Hast } from "hast";

import { defineBuiltinSelectorAdapter } from "../registry";
import type { SelectorAdapterSpec, SiteAdapter } from "../types";

/** Exact line match against `signature.meta` (`name=content\n...`), avoiding prefix/substring collisions. */
const hasMetaLine = (meta: string, line: string): boolean =>
	meta === line || meta.startsWith(`${line}\n`) || meta.endsWith(`\n${line}`) || meta.includes(`\n${line}\n`);

const hasMetaPrefix = (meta: string, prefix: string): boolean =>
	meta.startsWith(prefix) || meta.includes(`\n${prefix}`);

/** Widgets that appear inside article bodies on most platforms. */
const COMMON_NOISE = [
	".sr-only",
	"[aria-hidden='true'][class*='icon']",
	"button",
	".social-share",
	".share-buttons",
	".newsletter-signup",
];

/** The declarative adapters' specs; exported for the selector parity tests. */
export const DECLARATIVE_SPECS: SelectorAdapterSpec[] = [
	{
		id: "github",
		hosts: /(^|\.)github\.com$/,
		fingerprint: (signature) =>
			hasMetaLine(signature.meta, "hostname=github.com") ||
			(signature.classes.has("markdown-body") && hasMetaLine(signature.meta, "og:site_name=github")),
		// Issues and PRs expose a testid; repository landing pages render the README instead.
		content: ["[data-testid='issue-body']", "article.markdown-body", ".markdown-body"],
		remove: [
			".js-comment-edit-history",
			".Details-content--hidden",
			"clipboard-copy",
			"a.anchor",
			".octicon-link",
			...COMMON_NOISE,
		],
		minLength: 30,
	},
	{
		id: "mdn",
		hosts: /(^|\.)developer\.mozilla\.org$/,
		fingerprint: (signature) =>
			signature.tags.has("mdn-compat-table-lazy") ||
			((signature.classes.has("main-page-content") ||
				(signature.ids.has("content") && signature.classes.has("layout__content"))) &&
				(hasMetaLine(signature.meta, "og:site_name=mdn web docs") || signature.meta.includes("developer.mozilla.org"))),
		content: ["article.main-page-content", "main#content.layout__content", "main#content article"],
		remove: [
			"mdn-compat-table-lazy",
			"aside",
			".metadata",
			".article-footer",
			".toc-container",
			".sidebar",
			".page-footer",
			...COMMON_NOISE,
		],
		minLength: 100,
	},
	{
		id: "stackoverflow",
		hosts: /(^|\.)(stackoverflow\.com|stackexchange\.com|superuser\.com|serverfault\.com|askubuntu\.com)$/,
		fingerprint: (signature) =>
			signature.ids.has("mainbar") &&
			(hasMetaPrefix(signature.meta, "og:site_name=stack ") ||
				hasMetaLine(signature.meta, "og:site_name=super user") ||
				hasMetaLine(signature.meta, "og:site_name=server fault") ||
				hasMetaLine(signature.meta, "og:site_name=ask ubuntu")),
		content: ["#mainbar", ".question, .answer"],
		remove: [
			".js-post-menu",
			".post-menu",
			".user-info",
			".votecell",
			".comments-link",
			".js-add-link",
			...COMMON_NOISE,
		],
		minLength: 100,
	},
	{
		id: "npm",
		hosts: /(^|\.)npmjs\.com$/,
		fingerprint: (signature) => signature.ids.has("readme") && hasMetaLine(signature.meta, "og:site_name=npm"),
		content: ["#readme", "#package-tab-readme", "[class*='markdown']"],
		remove: COMMON_NOISE,
		minLength: 50,
	},
	{
		id: "zenn",
		hosts: /(^|\.)zenn\.dev$/,
		fingerprint: (signature) => signature.classes.has("znc") && hasMetaLine(signature.meta, "og:site_name=zenn"),
		content: [".znc"],
		remove: COMMON_NOISE,
		minLength: 50,
	},
	{
		id: "qiita",
		hosts: /(^|\.)qiita\.com$/,
		fingerprint: (signature) =>
			signature.classes.has("it-MdContent") || hasMetaLine(signature.meta, "og:site_name=qiita"),
		content: [".it-MdContent", "[class*='mdContent']", "article"],
		remove: [".code-copy", ".fa-link", ".code-lang", ...COMMON_NOISE],
		minLength: 50,
	},
	{
		id: "medium",
		hosts: /(^|\.)medium\.com$/,
		// Medium also powers custom domains; the fingerprint catches those.
		fingerprint: (signature) => hasMetaLine(signature.meta, "al:android:app_name=medium"),
		content: ["article section", "article", "[data-testid='storyContent']"],
		remove: ["[data-testid='audioPlayButton']", "[role='separator']", ...COMMON_NOISE],
		minLength: 200,
	},
	{
		id: "substack",
		hosts: /(^|\.)substack\.com$/,
		// Substack's custom domains are far more common than *.substack.com.
		fingerprint: (signature) => signature.classes.has("available-content"),
		content: [".available-content", ".body.markup", ".post-content"],
		remove: [
			".subscription-widget-wrap",
			".button-wrapper",
			".paywall",
			".image-link-expand",
			".captioned-button-wrap",
			".post-ufi",
			...COMMON_NOISE,
		],
		minLength: 200,
	},
	{
		id: "note",
		hosts: /(^|\.)note\.com$/,
		fingerprint: (signature) =>
			signature.classes.has("note-common-styles__textnote-body") ||
			hasMetaLine(signature.meta, "og:site_name=note（ノート）") ||
			hasMetaLine(signature.meta, "og:site_name=note"),
		content: [".note-common-styles__textnote-body", "[class*='textnote-body']"],
		remove: COMMON_NOISE,
		minLength: 50,
	},
	{
		id: "hatena",
		hosts: /(^|\.)(hatenablog\.com|hatenadiary\.(com|jp)|hateblo\.jp|hatenastaff\.com)$/,
		fingerprint: (signature) => signature.classes.has("hatenablog-entry") || signature.classes.has("hatena-body"),
		content: [".entry-content"],
		remove: [".entry-footer", ".social-buttons", ".hatena-asin-detail", ".table-of-contents", ...COMMON_NOISE],
		minLength: 100,
	},
	{
		id: "discourse",
		fingerprint: (signature) =>
			signature.generator.includes("discourse") ||
			(signature.classes.has("crawler-post") && signature.classes.has("post")),
		content: [".crawler-post", ".topic-post .cooked", "article .cooked"],
		remove: [".post-infos", ".post-menu-area", ".topic-map", ".crawler-post-meta", ...COMMON_NOISE],
		minLength: 100,
	},
	{
		id: "chatgpt",
		hosts: /(^|\.)(chatgpt\.com|chat\.openai\.com)$/,
		content: ["[data-message-author-role]", "article[data-testid^='conversation-turn']"],
		remove: COMMON_NOISE,
		minLength: 40,
	},
	{
		id: "claude",
		hosts: /(^|\.)claude\.ai$/,
		content: ["[data-testid='user-message'], .font-claude-message, .font-claude-response"],
		remove: COMMON_NOISE,
		minLength: 40,
	},
	{
		id: "bluesky",
		hosts: /(^|\.)bsky\.app$/,
		content: ["[data-testid^='postThreadItem']"],
		remove: COMMON_NOISE,
		minLength: 40,
	},
	{
		id: "mastodon",
		fingerprint: (signature) => signature.classes.has("detailed-status") && signature.classes.has("status__content"),
		content: [".detailed-status", ".status__content"],
		remove: [".detailed-status__meta", ".status__action-bar", ...COMMON_NOISE],
		minLength: 40,
	},
	{
		id: "wordpress",
		// Deliberately fingerprint-only: WordPress powers a large share of the web on its own
		// domains, so keying off a hostname would cover almost none of it.
		fingerprint: (signature) =>
			signature.generator.includes("wordpress") ||
			signature.classes.has("wp-block-post-content") ||
			signature.classes.has("wp-singular"),
		content: [".wp-block-post-content", ".entry-content", ".post-content", "article .content"],
		remove: [".sharedaddy", ".jp-relatedposts", ".wp-block-comments", "#comments", ...COMMON_NOISE],
		minLength: 150,
	},
	{
		id: "wikipedia",
		hosts: /(^|\.)(wikipedia\.org|wikimedia\.org|wikibooks\.org|wiktionary\.org|wikisource\.org)$/,
		fingerprint: (signature) => signature.classes.has("mw-parser-output"),
		content: [".mw-parser-output", "#mw-content-text"],
		remove: [
			".mw-editsection",
			".navbox",
			".navbox-inner",
			".vertical-navbox",
			".sidebar",
			".side-box",
			".metadata",
			".reflist",
			".refbegin",
			".sistersitebox",
			".ambox",
			".hatnote",
			".shortdescription",
			".mw-jump-link",
			".printfooter",
			".catlinks",
			"#toc",
			".toc",
			"table.mbox-small",
			...COMMON_NOISE,
		],
		minLength: 200,
	},
	{
		id: "reddit",
		hosts: /(^|\.)reddit\.com$/,
		fingerprint: (signature) => signature.tags.has("shreddit-post"),
		content: ["shreddit-post [slot='text-body']", "[data-test-id='post-content']", ".Post"],
		remove: ["faceplate-tracker[noun='comment_action_bar']", "shreddit-comment-action-row", ...COMMON_NOISE],
		// Reddit renders most of a thread into shadow roots that never reach the serialised HTML,
		// so a weak match here is worse than generic extraction. Decline unless a substantial
		// post body is actually present in the document.
		minLength: 600,
	},
	{
		id: "docusaurus",
		fingerprint: (signature) =>
			signature.classes.has("theme-doc-markdown") || signature.classes.has("docusaurus-mt-lg"),
		content: [".theme-doc-markdown", "article .markdown"],
		remove: [".theme-doc-toc-mobile", ".pagination-nav", ".theme-doc-version-banner", ...COMMON_NOISE],
		minLength: 150,
	},
	{
		id: "vitepress",
		fingerprint: (signature) => signature.classes.has("vp-doc") || signature.classes.has("VPDoc"),
		content: [".vp-doc > div", ".vp-doc", ".VPDoc .content-container"],
		remove: [".VPDocFooter", ".vp-doc-footer", ".header-anchor", ...COMMON_NOISE],
		minLength: 150,
	},
	{
		id: "starlight",
		fingerprint: (signature) => signature.classes.has("sl-markdown-content"),
		content: [".sl-markdown-content"],
		remove: [".sl-anchor-link", ...COMMON_NOISE],
		minLength: 100,
	},
	{
		id: "nextra",
		fingerprint: (signature) => signature.classes.has("nextra-content"),
		content: ["article.nextra-content", "main.nextra-content", ".nextra-content"],
		remove: [".nextra-toc", ".nextra-breadcrumb", ...COMMON_NOISE],
		minLength: 100,
	},
	{
		id: "mintlify",
		fingerprint: (signature) =>
			signature.ids.has("content-area") &&
			(signature.classes.has("mdx-content") || hasMetaLine(signature.meta, "generator=mintlify")),
		content: ["#content-area .mdx-content", "#content-area"],
		remove: ["#table-of-contents", ...COMMON_NOISE],
		minLength: 100,
	},
	{
		id: "fumadocs",
		fingerprint: (signature) => signature.ids.has("nd-page") || signature.classes.has("fd-steps"),
		content: ["#nd-page article", "article.prose"],
		remove: COMMON_NOISE,
		minLength: 100,
	},
	{
		id: "mkdocs",
		fingerprint: (signature) => signature.classes.has("md-content__inner"),
		content: [".md-content__inner", "[data-md-component='content']"],
		remove: [".md-source-file", ".md-feedback", ".headerlink", ...COMMON_NOISE],
		minLength: 150,
	},
	{
		id: "readthedocs",
		fingerprint: (signature) => signature.classes.has("rst-content"),
		content: [".rst-content", "[role='main']"],
		remove: [".headerlink", ".rst-footer-buttons", ".wy-breadcrumbs", ...COMMON_NOISE],
		minLength: 150,
	},
	{
		id: "gitbook",
		fingerprint: (signature) => signature.classes.has("gitbook-root"),
		content: ["[data-testid='page.contentEditor']", "main article"],
		remove: COMMON_NOISE,
		minLength: 150,
	},
];

export const DECLARATIVE_ADAPTERS: SiteAdapter[] = DECLARATIVE_SPECS.map(defineBuiltinSelectorAdapter);

/** Exposed for tests and for callers that want to reference one adapter by name. */
export const declarativeAdapterById = (id: string): SiteAdapter | undefined =>
	DECLARATIVE_ADAPTERS.find((adapter) => adapter.id === id);

export type { Hast };
