package burp;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Timer;
import java.util.TimerTask;
import java.util.concurrent.atomic.AtomicReference;

/**
 * PanghuSec 后端 API 的客户端，只用扩展需要的六个端点：
 *
 * <pre>
 * POST /api/auth/login          用户名/密码换 token
 * GET  /api/auth/validate       校验 token
 * GET  /api/projects?limit=500  项目列表（发送/存证据时选项目）
 * GET  /api/roles               角色列表（发送时选角色）
 * POST /api/agent/stream        单代理流式对话（SSE）
 * POST /api/multi-agent/stream  多代理流式对话（SSE，带 orchestration）
 * POST /api/agent-loop/cancel   按 conversationId 取消运行中的任务
 * POST /api/evidence/import     把 Burp 报文存入证据账本
 * </pre>
 *
 * <p>鉴权统一走 {@code Authorization: Bearer <token>}；错误响应体形如
 * {@code {"error": "..."}}，这里把服务端原文透传给界面，不吞信息。
 *
 * <p>同一时刻只跟踪一条“当前连接”（验证或流式对话），界面上的
 * Cancel/Stop 通过 {@link #abortCurrent()} 断开它并中断工作线程。
 */
final class PanghuSecApiClient {

    private static final int CONNECT_TIMEOUT_MS = 4_000;
    private static final int SHORT_READ_TIMEOUT_MS = 5_000;
    private static final int EVIDENCE_READ_TIMEOUT_MS = 15_000;
    /** 登录+校验整段的上限，避免两次读超时叠加把用户晾在界面上。 */
    private static final int AUTH_DEADLINE_MS = 10_000;
    /** 用户名长度上限（按 Unicode 码点计），与后端账号规则对齐。 */
    private static final int USERNAME_MAX_CODE_POINTS = 64;

    private final AtomicReference<HttpURLConnection> currentConnection = new AtomicReference<>();
    private final AtomicReference<Thread> currentThread = new AtomicReference<>();

    // ------------------------------------------------------------ 值对象

    /** 连接配置：后端地址与登录凭据。用户名在构造时去首尾空白，密码原样保留。 */
    static final class Endpoint {
        final String baseUrl;
        final String username;
        final String password;

        Endpoint(String baseUrl, String username, String password) {
            this.baseUrl = baseUrl;
            this.username = username == null ? "" : username.trim();
            this.password = password == null ? "" : password;
        }
    }

    /**
     * 对话模式。单代理走 /api/agent/stream；其余三种走
     * /api/multi-agent/stream 并以 orchestration 字段区分编排方式
     * （取值与后端一致：deep / plan_execute / supervisor）。
     */
    enum AgentMode {
        SINGLE("Single Agent", "/api/agent/stream", null),
        DEEP("Deep", "/api/multi-agent/stream", "deep"),
        PLAN_EXECUTE("Plan-Execute", "/api/multi-agent/stream", "plan_execute"),
        SUPERVISOR("Supervisor", "/api/multi-agent/stream", "supervisor");

        final String label;
        final String streamPath;
        final String orchestration;

        AgentMode(String label, String streamPath, String orchestration) {
            this.label = label;
            this.streamPath = streamPath;
            this.orchestration = orchestration;
        }

        @Override
        public String toString() {
            return label;
        }
    }

    /** 项目下拉项；id 为空表示不绑定项目。 */
    static final class ProjectChoice {
        final String id;
        final String label;

        ProjectChoice(String id, String label) {
            this.id = id == null ? "" : id;
            this.label = label == null || label.isEmpty() ? this.id : label;
        }

        @Override
        public String toString() {
            return label.isEmpty() ? "(无)" : label;
        }
    }

    /** 角色下拉项；name 为空表示使用后端默认角色。 */
    static final class RoleChoice {
        final String name;
        final String label;

        RoleChoice(String name, String label) {
            this.name = name == null ? "" : name;
            this.label = label == null || label.isEmpty()
                    ? (this.name.isEmpty() ? "默认" : this.name)
                    : label;
        }

        @Override
        public String toString() {
            return label;
        }
    }

    /** SSE 事件回调，在流式工作线程上调用；界面更新需自行切回 EDT。 */
    interface StreamEvents {
        /** 收到一个事件：type/message 为顶层字段，event 为完整解析结果。 */
        void onEvent(String type, String message, Map<String, Object> event);

        /** 流异常结束；用户主动停止时 message 为 "Cancelled."。 */
        void onFailure(String message);

        /** 流正常读完（服务端发完 done 或关闭连接）。 */
        void onFinished();
    }

    // ------------------------------------------------------------ 当前连接管理

    boolean hasCurrentRequest() {
        return currentConnection.get() != null;
    }

    /** 断开当前连接并中断其工作线程；没有当前请求时无事发生。 */
    void abortCurrent() {
        HttpURLConnection connection = currentConnection.getAndSet(null);
        if (connection != null) {
            connection.disconnect();
        }
        Thread thread = currentThread.getAndSet(null);
        if (thread != null) {
            thread.interrupt();
        }
    }

    private void track(HttpURLConnection connection) {
        currentThread.set(Thread.currentThread());
        currentConnection.set(connection);
    }

    private void untrack(HttpURLConnection connection) {
        if (currentConnection.compareAndSet(connection, null)) {
            currentThread.set(null);
        }
    }

    // ------------------------------------------------------------ 登录与校验

    /**
     * 登录并校验 token，整段不超过约 10 秒；超时或被取消时抛 IOException。
     * 登录失败时不会再发校验请求。
     */
    String loginAndValidate(Endpoint endpoint) throws IOException {
        Thread worker = Thread.currentThread();
        Timer deadline = new Timer("PanghuSec-AuthDeadline", true);
        deadline.schedule(new TimerTask() {
            @Override
            public void run() {
                worker.interrupt();
                abortCurrent();
            }
        }, AUTH_DEADLINE_MS);
        try {
            String token = login(endpoint);
            if (Thread.interrupted()) {
                throw authTimeout();
            }
            validate(endpoint.baseUrl, token);
            if (Thread.interrupted()) {
                throw authTimeout();
            }
            return token;
        } catch (SocketTimeoutException e) {
            throw authTimeout();
        } finally {
            deadline.cancel();
        }
    }

    private static IOException authTimeout() {
        return new IOException("Connection timed out (~" + (AUTH_DEADLINE_MS / 1000)
                + "s). Check host/port and the HTTPS checkbox.");
    }

    private String login(Endpoint endpoint) throws IOException {
        String username = endpoint.username;
        if (username.isEmpty()
                || username.codePointCount(0, username.length()) > USERNAME_MAX_CODE_POINTS) {
            throw new IOException("Username is required and must not exceed "
                    + USERNAME_MAX_CODE_POINTS + " characters");
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("username", username);
        payload.put("password", endpoint.password);

        HttpURLConnection connection = open(endpoint.baseUrl + "/api/auth/login",
                CONNECT_TIMEOUT_MS, SHORT_READ_TIMEOUT_MS);
        track(connection);
        try {
            Reply reply = exchange(connection, "POST", null, JsonLite.write(payload));
            if (looksLikeHtml(reply)) {
                // 多半是地址填错、打到了网页而不是 API，给一句能照着排查的话。
                throw new IOException("Login failed: server returned HTML, not API JSON. "
                        + "Check host/port and make sure it points at the PanghuSec backend.");
            }
            Map<String, Object> body = parseQuietly(reply.body);
            String serverError = JsonLite.stringField(body, "error");
            if (!reply.isSuccess()) {
                throw new IOException(serverError.isEmpty()
                        ? "Login failed (" + reply.status + ")."
                        : "Login failed (" + reply.status + "): " + serverError);
            }
            if (!serverError.isEmpty()) {
                throw new IOException("Login failed: " + serverError);
            }
            String token = JsonLite.stringField(body, "token");
            if (token.isEmpty()) {
                throw new IOException("Login response missing token. "
                        + "Check the backend address and credentials.");
            }
            return token;
        } finally {
            untrack(connection);
            connection.disconnect();
        }
    }

    private void validate(String baseUrl, String token) throws IOException {
        HttpURLConnection connection = open(baseUrl + "/api/auth/validate",
                CONNECT_TIMEOUT_MS, SHORT_READ_TIMEOUT_MS);
        track(connection);
        try {
            Reply reply = exchange(connection, "GET", token, null);
            if (!reply.isSuccess()) {
                String serverError = JsonLite.stringField(parseQuietly(reply.body), "error");
                throw new IOException("Validate failed (" + reply.status + ")"
                        + (serverError.isEmpty() ? "." : ": " + serverError));
            }
        } finally {
            untrack(connection);
            connection.disconnect();
        }
    }

    // ------------------------------------------------------------ 项目与角色

    /** 项目列表，首项固定为“(无)”；已归档项目在标签后标注。 */
    List<ProjectChoice> fetchProjects(Endpoint endpoint, String token) throws IOException {
        Map<String, Object> body = authorizedGet(endpoint.baseUrl, token, "/api/projects?limit=500");
        List<ProjectChoice> choices = new ArrayList<>();
        choices.add(new ProjectChoice("", "(无)"));
        for (Map<String, Object> project : JsonLite.objectListField(body, "projects")) {
            String id = JsonLite.stringField(project, "id");
            if (id.isEmpty()) {
                continue;
            }
            String name = JsonLite.stringField(project, "name");
            String label = name.isEmpty() ? id : name;
            if ("archived".equalsIgnoreCase(JsonLite.stringField(project, "status"))) {
                label += " [已归档]";
            }
            choices.add(new ProjectChoice(id, label));
        }
        return choices;
    }

    /** 角色列表，首项固定为“默认”；enabled=false 的角色不列出。 */
    List<RoleChoice> fetchRoles(Endpoint endpoint, String token) throws IOException {
        Map<String, Object> body = authorizedGet(endpoint.baseUrl, token, "/api/roles");
        List<RoleChoice> choices = new ArrayList<>();
        choices.add(new RoleChoice("", "默认"));
        for (Map<String, Object> role : JsonLite.objectListField(body, "roles")) {
            if (!JsonLite.booleanField(role, "enabled", true)) {
                continue;
            }
            String name = JsonLite.stringField(role, "name");
            if (!name.isEmpty()) {
                choices.add(new RoleChoice(name, name));
            }
        }
        return choices;
    }

    private Map<String, Object> authorizedGet(String baseUrl, String token, String path) throws IOException {
        HttpURLConnection connection = open(baseUrl + path, CONNECT_TIMEOUT_MS, SHORT_READ_TIMEOUT_MS);
        try {
            Reply reply = exchange(connection, "GET", token, null);
            if (!reply.isSuccess()) {
                String serverError = JsonLite.stringField(parseQuietly(reply.body), "error");
                throw new IOException("GET " + path + " failed (" + reply.status + ")"
                        + (serverError.isEmpty() ? "." : ": " + serverError));
            }
            return parseQuietly(reply.body);
        } finally {
            connection.disconnect();
        }
    }

    // ------------------------------------------------------------ 流式对话

    /**
     * 在新线程里发起一次流式对话并逐条回调 SSE 事件。
     * 请求体字段与后端 ChatRequest 对齐：message 必填，conversationId
     * 传空串表示新建会话，role/projectId/orchestration 按需附带。
     */
    void streamChat(Endpoint endpoint, String token, String message,
                    String role, String projectId, AgentMode mode, StreamEvents events) {
        AgentMode effectiveMode = mode != null ? mode : AgentMode.SINGLE;
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("message", message);
        payload.put("conversationId", "");
        payload.put("role", role == null ? "" : role);
        if (projectId != null && !projectId.trim().isEmpty()) {
            payload.put("projectId", projectId.trim());
        }
        if (effectiveMode.orchestration != null) {
            payload.put("orchestration", effectiveMode.orchestration);
        }
        String requestBody = JsonLite.write(payload);
        String url = endpoint.baseUrl + effectiveMode.streamPath;

        Thread worker = new Thread(() -> runStream(url, token, requestBody, events), "PanghuSec-Stream");
        worker.setDaemon(true);
        worker.start();
    }

    private void runStream(String url, String token, String requestBody, StreamEvents events) {
        HttpURLConnection connection = null;
        try {
            // SSE 长连接不设读超时，靠服务端心跳帧与用户 Stop 控制生命周期。
            connection = open(url, CONNECT_TIMEOUT_MS, 0);
            track(connection);
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Accept", "text/event-stream");
            connection.setRequestProperty("Authorization", "Bearer " + token);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(requestBody.getBytes(StandardCharsets.UTF_8));
            }

            int status = connection.getResponseCode();
            InputStream stream = status >= 200 && status < 300
                    ? connection.getInputStream()
                    : connection.getErrorStream();
            if (stream == null) {
                throw new IOException("No response body (HTTP " + status + ")");
            }
            if (status < 200 || status >= 300) {
                String body = readFully(stream);
                String serverError = JsonLite.stringField(parseQuietly(body), "error");
                throw new IOException(serverError.isEmpty()
                        ? "Stream request failed (" + status + ")."
                        : "Stream request failed (" + status + "): " + serverError);
            }

            boolean sawDone = false;
            try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                String line;
                while (!sawDone && (line = reader.readLine()) != null) {
                    if (Thread.currentThread().isInterrupted()) {
                        break;
                    }
                    // SSE 帧形如 "data: {json}"，心跳注释行（以 ':' 开头）直接跳过。
                    if (!line.startsWith("data:")) {
                        continue;
                    }
                    String json = line.substring("data:".length()).trim();
                    if (json.isEmpty()) {
                        continue;
                    }
                    Map<String, Object> event;
                    try {
                        event = JsonLite.parseObject(json);
                    } catch (IllegalArgumentException malformed) {
                        continue; // 单帧损坏不中断整条流
                    }
                    String type = JsonLite.stringField(event, "type");
                    events.onEvent(type, JsonLite.stringField(event, "message"), event);
                    sawDone = "done".equals(type);
                }
            }
            if (Thread.currentThread().isInterrupted()) {
                events.onFailure("Cancelled.");
            } else {
                events.onFinished();
            }
        } catch (Exception e) {
            if (wasAborted(e)) {
                events.onFailure("Cancelled.");
            } else {
                events.onFailure(e.getMessage() != null ? e.getMessage() : e.toString());
            }
        } finally {
            if (connection != null) {
                untrack(connection);
                connection.disconnect();
            }
        }
    }

    /** 判断异常是否来自用户主动停止（断开连接/中断线程）而非真实故障。 */
    private static boolean wasAborted(Throwable error) {
        if (Thread.currentThread().isInterrupted()) {
            return true;
        }
        if (error instanceof SocketTimeoutException) {
            return false;
        }
        String message = error.getMessage();
        if (message == null) {
            return false;
        }
        String lower = message.toLowerCase();
        return lower.contains("cancel") || lower.contains("abort") || lower.contains("closed");
    }

    /** 按 conversationId 请求后端取消运行中的任务。 */
    void cancelConversation(String baseUrl, String token, String conversationId) throws IOException {
        if (conversationId == null || conversationId.trim().isEmpty()) {
            throw new IOException("Missing conversationId.");
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("conversationId", conversationId.trim());
        HttpURLConnection connection = open(baseUrl + "/api/agent-loop/cancel",
                CONNECT_TIMEOUT_MS, SHORT_READ_TIMEOUT_MS);
        try {
            Reply reply = exchange(connection, "POST", token, JsonLite.write(payload));
            if (!reply.isSuccess()) {
                String serverError = JsonLite.stringField(parseQuietly(reply.body), "error");
                throw new IOException(serverError.isEmpty()
                        ? "Cancel failed (" + reply.status + ")."
                        : "Cancel failed (" + reply.status + "): " + serverError);
            }
        } finally {
            connection.disconnect();
        }
    }

    // ------------------------------------------------------------ 证据导入

    /**
     * 把一条 Burp 报文存入证据账本，返回后端生成的 evidence_id。
     * 字段名与后端 EvidenceImportRequest 一致（snake_case），
     * source 固定为 burp_suite（后端只接受该来源枚举之一）。
     */
    String importEvidence(Endpoint endpoint, String token,
                          CapturedMessageText.EvidenceParts parts,
                          String projectId, String note) throws IOException {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("source", "burp_suite");
        payload.put("method", parts.method == null || parts.method.isEmpty() ? "GET" : parts.method);
        payload.put("url", parts.url);
        payload.put("status", parts.status);
        payload.put("request_headers", parts.requestHeaders);
        payload.put("request_body", parts.requestBody);
        payload.put("response_headers", parts.responseHeaders);
        payload.put("response_body", parts.responseBody);
        payload.put("truncated", false);
        if (projectId != null && !projectId.trim().isEmpty()) {
            payload.put("project_id", projectId.trim());
        }
        if (note != null && !note.trim().isEmpty()) {
            payload.put("note", note.trim());
        }

        HttpURLConnection connection = open(endpoint.baseUrl + "/api/evidence/import",
                CONNECT_TIMEOUT_MS, EVIDENCE_READ_TIMEOUT_MS);
        try {
            Reply reply = exchange(connection, "POST", token, JsonLite.write(payload));
            Map<String, Object> body = parseQuietly(reply.body);
            if (!reply.isSuccess()) {
                String serverError = JsonLite.stringField(body, "error");
                throw new IOException(serverError.isEmpty()
                        ? "Import evidence failed (" + reply.status + ")."
                        : "Import evidence failed (" + reply.status + "): " + serverError);
            }
            return JsonLite.stringField(body, "evidence_id");
        } finally {
            connection.disconnect();
        }
    }

    // ------------------------------------------------------------ 底层收发

    private static HttpURLConnection open(String url, int connectTimeoutMs, int readTimeoutMs)
            throws IOException {
        return PanghuSecTls.open(new URL(url), connectTimeoutMs, readTimeoutMs);
    }

    /** 一次请求/响应的结果：状态码、Content-Type 与已读完的响应体。 */
    private static final class Reply {
        final int status;
        final String contentType;
        final String body;

        Reply(int status, String contentType, String body) {
            this.status = status;
            this.contentType = contentType;
            this.body = body;
        }

        boolean isSuccess() {
            return status >= 200 && status < 300;
        }
    }

    /**
     * 发一个带 JSON 的请求并读完响应。token 为 null 时不带 Authorization
     * （登录请求）；jsonBody 为 null 时不写请求体（GET）。
     */
    private static Reply exchange(HttpURLConnection connection, String method,
                                  String token, String jsonBody) throws IOException {
        connection.setRequestMethod(method);
        connection.setRequestProperty("Accept", "application/json");
        if (token != null) {
            connection.setRequestProperty("Authorization", "Bearer " + token);
        }
        if (jsonBody != null) {
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json");
            try (OutputStream out = connection.getOutputStream()) {
                out.write(jsonBody.getBytes(StandardCharsets.UTF_8));
            }
        }
        int status = connection.getResponseCode();
        InputStream stream = status >= 200 && status < 300
                ? connection.getInputStream()
                : connection.getErrorStream();
        return new Reply(status, connection.getHeaderField("Content-Type"), readFully(stream));
    }

    private static String readFully(InputStream stream) throws IOException {
        if (stream == null) {
            return "";
        }
        StringBuilder body = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            char[] buffer = new char[8192];
            int read;
            while ((read = reader.read(buffer)) != -1) {
                body.append(buffer, 0, read);
            }
        }
        return body.toString().trim();
    }

    /** 响应体不是合法 JSON 时返回空 Map，让上层按状态码报错而不是抛解析异常。 */
    private static Map<String, Object> parseQuietly(String body) {
        try {
            return JsonLite.parseObject(body);
        } catch (IllegalArgumentException e) {
            return new LinkedHashMap<>();
        }
    }

    private static boolean looksLikeHtml(Reply reply) {
        if (reply.contentType != null && reply.contentType.toLowerCase().contains("text/html")) {
            return true;
        }
        String body = reply.body.trim().toLowerCase();
        return body.startsWith("<!doctype html") || body.startsWith("<html")
                || body.contains("<head>") || body.contains("<body");
    }
}
