package burp;

import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 把 Burp 里选中的一条 HTTP 报文整理成 PanghuSec 需要的两种形态：
 * <ul>
 *   <li>发给 Agent 的测试指令文本（指令 + 目标 + 原始请求 + 响应摘要）</li>
 *   <li>存入证据账本的结构化字段（方法、URL、状态码、头表、请求/响应体）</li>
 * </ul>
 *
 * <p>字节一律按 ISO-8859-1 解码：HTTP 报文是字节流，这样每个字节与字符
 * 一一对应，不会因为非法 UTF-8 序列丢内容；真正发给后端的 JSON 再由
 * {@link JsonLite} 转义。
 */
final class CapturedMessageText {

    private CapturedMessageText() {
    }

    /** 响应体带进指令文本的最大字节数，避免把大文件塞进模型上下文。 */
    private static final int RESPONSE_SNIPPET_LIMIT = 4096;

    /** 侧边栏标题里路径部分的最大长度。 */
    private static final int TITLE_PATH_LIMIT = 80;

    static final String DEFAULT_INSTRUCTION =
            "针对该流量做 Web 渗透测试并输出测试结果。要求：只针对这一条接口流量测试，不要扩展到其它接口。";

    /** 侧边栏里一条运行记录的标题，如 {@code POST api.example.com/login?}。 */
    static String titleOf(IExtensionHelpers helpers, IHttpRequestResponse message) {
        IRequestInfo request = helpers.analyzeRequest(message);
        URL url = request.getUrl();
        if (url == null) {
            return request.getMethod() + " (unknown target)";
        }
        String path = url.getPath();
        if (path == null || path.isEmpty()) {
            path = "/";
        }
        if (path.length() > TITLE_PATH_LIMIT) {
            path = path.substring(0, TITLE_PATH_LIMIT - 3) + "...";
        }
        String queryMark = url.getQuery() != null && !url.getQuery().isEmpty() ? "?" : "";
        return request.getMethod() + " " + url.getHost() + path + queryMark;
    }

    /**
     * 拼装发给 Agent 的完整指令：用户指令在前，随后是目标行、原始请求，
     * 有响应时附一段截断后的响应摘要供对照。
     */
    static String instructionFor(IExtensionHelpers helpers, IHttpRequestResponse message, String instruction) {
        IRequestInfo request = helpers.analyzeRequest(message);
        String headline = instruction == null || instruction.trim().isEmpty()
                ? DEFAULT_INSTRUCTION
                : instruction.trim();
        String target = request.getUrl() != null ? request.getUrl().toString() : "(unknown target)";

        StringBuilder out = new StringBuilder();
        out.append(headline).append("\n\n");
        out.append("[Target]\n").append(request.getMethod()).append(' ').append(target).append("\n\n");
        out.append("[Request]\n");
        out.append(String.join("\n", request.getHeaders())).append("\n\n");
        out.append(bodyText(message.getRequest(), request.getBodyOffset(), Integer.MAX_VALUE));

        byte[] responseBytes = message.getResponse();
        if (responseBytes != null && responseBytes.length > 0) {
            IResponseInfo response = helpers.analyzeResponse(responseBytes);
            out.append("\n\n[Response excerpt]\n");
            out.append(String.join("\n", response.getHeaders())).append("\n\n");
            out.append(bodyText(responseBytes, response.getBodyOffset(), RESPONSE_SNIPPET_LIMIT));
        }
        return out.toString();
    }

    /** 证据导入所需的结构化拆解结果。 */
    static final class EvidenceParts {
        final String method;
        final String url;
        final int status;
        final Map<String, List<String>> requestHeaders;
        final String requestBody;
        final Map<String, List<String>> responseHeaders;
        final String responseBody;

        EvidenceParts(String method, String url, int status,
                      Map<String, List<String>> requestHeaders, String requestBody,
                      Map<String, List<String>> responseHeaders, String responseBody) {
            this.method = method;
            this.url = url;
            this.status = status;
            this.requestHeaders = requestHeaders;
            this.requestBody = requestBody;
            this.responseHeaders = responseHeaders;
            this.responseBody = responseBody;
        }
    }

    /** 把一条 Burp 报文拆成证据导入的字段；没有响应时状态码为 0、响应部分为空。 */
    static EvidenceParts evidenceParts(IExtensionHelpers helpers, IHttpRequestResponse message) {
        IRequestInfo request = helpers.analyzeRequest(message);
        String method = request.getMethod();
        String url = request.getUrl() != null ? request.getUrl().toString() : "";
        Map<String, List<String>> requestHeaders = headerTable(request.getHeaders());
        String requestBody = bodyText(message.getRequest(), request.getBodyOffset(), Integer.MAX_VALUE);

        int status = 0;
        Map<String, List<String>> responseHeaders = new LinkedHashMap<>();
        String responseBody = "";
        byte[] responseBytes = message.getResponse();
        if (responseBytes != null && responseBytes.length > 0) {
            IResponseInfo response = helpers.analyzeResponse(responseBytes);
            status = response.getStatusCode();
            responseHeaders = headerTable(response.getHeaders());
            responseBody = bodyText(responseBytes, response.getBodyOffset(), Integer.MAX_VALUE);
        }
        return new EvidenceParts(method, url, status, requestHeaders, requestBody, responseHeaders, responseBody);
    }

    /**
     * Burp 的头列表第一行是请求行/状态行，跳过；其余按首个冒号拆成
     * 名称 → 值列表（同名头合并，顺序保持出现次序）。
     */
    private static Map<String, List<String>> headerTable(List<String> headerLines) {
        Map<String, List<String>> table = new LinkedHashMap<>();
        if (headerLines == null) {
            return table;
        }
        for (int i = 1; i < headerLines.size(); i++) {
            String line = headerLines.get(i);
            if (line == null) {
                continue;
            }
            int colon = line.indexOf(':');
            if (colon <= 0) {
                continue;
            }
            String name = line.substring(0, colon).trim();
            if (name.isEmpty()) {
                continue;
            }
            String value = line.substring(colon + 1).trim();
            table.computeIfAbsent(name, k -> new ArrayList<>()).add(value);
        }
        return table;
    }

    /** 取报文体文本（最多 maxBytes 字节），偏移越界时返回空串。 */
    private static String bodyText(byte[] raw, int bodyOffset, int maxBytes) {
        if (raw == null || bodyOffset < 0 || bodyOffset >= raw.length) {
            return "";
        }
        int length = Math.min(raw.length - bodyOffset, maxBytes);
        return new String(raw, bodyOffset, length, StandardCharsets.ISO_8859_1);
    }
}
