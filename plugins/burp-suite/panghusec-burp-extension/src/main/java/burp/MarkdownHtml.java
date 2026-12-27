package burp;

/**
 * 把 Agent 最终回复的 Markdown 转成 Swing {@code JEditorPane} 能显示的 HTML。
 *
 * <p>只覆盖回复里实际出现的子集：ATX 标题、围栏代码块、无序列表、段落，
 * 以及行内代码和加粗。不是 CommonMark 实现——表格、链接、图片等会以
 * 原文段落形式呈现，信息不丢。所有文本先做 HTML 转义再套样式标记，
 * 回复内容里混入的标签不会被当作 HTML 执行。
 */
final class MarkdownHtml {

    private MarkdownHtml() {
    }

    /** Swing 的 HTML 引擎不给标题默认字号，样式表里逐级写死。 */
    private static final String STYLE =
            "body{font-family:sans-serif;font-size:13px;line-height:1.45;margin:10px;color:#111111;}"
                    + "code,pre{font-family:monospace;}"
                    + "code{font-size:12px;background:#f6f8fa;border:1px solid #e5e7eb;padding:0 4px;}"
                    + "pre{font-size:12px;background:#f6f8fa;border:1px solid #e5e7eb;padding:10px;}"
                    + "pre code{background:transparent;border:none;padding:0;}"
                    + "p{margin:6px 0;}"
                    + "h1{font-size:20px;margin:14px 0 6px 0;}"
                    + "h2{font-size:18px;margin:14px 0 6px 0;}"
                    + "h3{font-size:16px;margin:12px 0 5px 0;}"
                    + "h4{font-size:14px;margin:12px 0 5px 0;}"
                    + "h5{font-size:13px;margin:10px 0 4px 0;}"
                    + "h6{font-size:13px;margin:10px 0 4px 0;}"
                    + "ul{margin:4px 0 8px 18px;padding:0;}";

    static String render(String markdown) {
        String source = markdown == null ? "" : markdown;
        StringBuilder html = new StringBuilder(source.length() + 1024);
        html.append("<html><head><meta charset='utf-8'><style>").append(STYLE)
                .append("</style></head><body>");

        boolean inCodeBlock = false;
        boolean inList = false;
        StringBuilder code = new StringBuilder();

        for (String rawLine : source.split("\r?\n", -1)) {
            String line = rawLine == null ? "" : rawLine;
            String trimmed = line.trim();

            if (trimmed.startsWith("```")) {
                if (inCodeBlock) {
                    html.append("<pre><code>").append(escape(code.toString())).append("</code></pre>");
                    code.setLength(0);
                    inCodeBlock = false;
                } else {
                    inList = closeList(html, inList);
                    inCodeBlock = true;
                }
                continue;
            }
            if (inCodeBlock) {
                code.append(line).append('\n');
                continue;
            }
            if (trimmed.isEmpty()) {
                inList = closeList(html, inList);
                continue;
            }

            int heading = headingLevel(trimmed);
            if (heading > 0) {
                inList = closeList(html, inList);
                html.append("<h").append(heading).append('>')
                        .append(inline(trimmed.substring(heading).trim()))
                        .append("</h").append(heading).append('>');
                continue;
            }

            if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
                if (!inList) {
                    html.append("<ul>");
                    inList = true;
                }
                html.append("<li>").append(inline(trimmed.substring(2).trim())).append("</li>");
                continue;
            }

            inList = closeList(html, inList);
            html.append("<p>").append(inline(trimmed)).append("</p>");
        }

        if (inCodeBlock) {
            // 未闭合的围栏也把已收集的代码吐出来，不吞内容。
            html.append("<pre><code>").append(escape(code.toString())).append("</code></pre>");
        }
        closeList(html, inList);
        html.append("</body></html>");
        return html.toString();
    }

    private static boolean closeList(StringBuilder html, boolean inList) {
        if (inList) {
            html.append("</ul>");
        }
        return false;
    }

    /** ATX 标题级别（1-6）；不是标题返回 0。要求 # 后跟空白，避免误伤 "#tag"。 */
    private static int headingLevel(String trimmed) {
        int level = 0;
        while (level < trimmed.length() && trimmed.charAt(level) == '#') {
            level++;
        }
        boolean valid = level >= 1 && level <= 6
                && level < trimmed.length()
                && Character.isWhitespace(trimmed.charAt(level));
        return valid ? level : 0;
    }

    /** 行内格式：先转义，再处理 `代码` 与 **加粗**（不支持嵌套）。 */
    private static String inline(String text) {
        return bold(codeSpans(escape(text)));
    }

    private static String codeSpans(String escaped) {
        StringBuilder out = new StringBuilder(escaped.length() + 16);
        int i = 0;
        while (i < escaped.length()) {
            int open = escaped.indexOf('`', i);
            if (open < 0) {
                out.append(escaped, i, escaped.length());
                break;
            }
            int close = escaped.indexOf('`', open + 1);
            if (close < 0) {
                // 落单的反引号按原文保留。
                out.append(escaped, i, escaped.length());
                break;
            }
            out.append(escaped, i, open);
            out.append("<code>").append(escaped, open + 1, close).append("</code>");
            i = close + 1;
        }
        return out.toString();
    }

    private static String bold(String escaped) {
        StringBuilder out = new StringBuilder(escaped.length() + 16);
        int i = 0;
        while (i < escaped.length()) {
            int open = escaped.indexOf("**", i);
            if (open < 0) {
                out.append(escaped, i, escaped.length());
                break;
            }
            int close = escaped.indexOf("**", open + 2);
            if (close < 0) {
                out.append(escaped, i, escaped.length());
                break;
            }
            out.append(escaped, i, open);
            out.append("<b>").append(escaped, open + 2, close).append("</b>");
            i = close + 2;
        }
        return out.toString();
    }

    private static String escape(String text) {
        StringBuilder out = new StringBuilder(text.length() + 16);
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            switch (c) {
                case '&':
                    out.append("&amp;");
                    break;
                case '<':
                    out.append("&lt;");
                    break;
                case '>':
                    out.append("&gt;");
                    break;
                case '"':
                    out.append("&quot;");
                    break;
                default:
                    out.append(c);
            }
        }
        return out.toString();
    }
}
