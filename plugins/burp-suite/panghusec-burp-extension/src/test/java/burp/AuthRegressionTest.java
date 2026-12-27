package burp;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.lang.reflect.Field;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import javax.swing.JTextField;
import javax.swing.SwingUtilities;

/**
 * 无框架的独立回归测试，入口见仓库根目录 scripts/test-plugin-auth.sh。
 *
 * <p>覆盖 RBAC 登录的关键语义：用户名去空白且有长度上限、密码原样传输
 * （含空格/引号/反斜杠/换行/中文）、登录失败不发校验请求且透传服务端
 * 错误、界面默认 admin、切换账号作废旧 token。另附 JsonLite 与
 * MarkdownHtml 的基本往返检查，防止工具类改坏。
 */
public final class AuthRegressionTest {

    private AuthRegressionTest() {
    }

    private static void check(boolean condition, String label) {
        if (!condition) {
            throw new AssertionError("FAILED: " + label);
        }
    }

    public static void main(String[] args) throws Exception {
        checkJsonLite();
        checkMarkdownHtml();
        checkLoginFlow();
        checkPanelAccountSwitch();
        System.out.println("PASS: Burp RBAC login, errors, escaping, and account switch");
    }

    // ------------------------------------------------------------ 工具类

    private static void checkJsonLite() {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("username", "研究员\"\\");
        payload.put("password", "  p\"\\\n密码  ");
        payload.put("status", 200);
        payload.put("truncated", false);
        Map<String, Object> roundTrip = JsonLite.parseObject(JsonLite.write(payload));
        check("研究员\"\\".equals(JsonLite.stringField(roundTrip, "username")), "json username roundtrip");
        check("  p\"\\\n密码  ".equals(JsonLite.stringField(roundTrip, "password")), "json password roundtrip");
        check(!JsonLite.booleanField(roundTrip, "truncated", true), "json boolean roundtrip");

        // SSE conversation 事件：conversationId 在 data 子对象里。
        Map<String, Object> event = JsonLite.parseObject(
                "{\"type\":\"conversation\",\"message\":\"\",\"data\":{\"conversationId\":\"c-1\",\"runId\":\"r-1\"}}");
        check("c-1".equals(JsonLite.stringField(JsonLite.objectField(event, "data"), "conversationId")),
                "nested conversationId");

        Map<String, Object> listing = JsonLite.parseObject(
                "{\"projects\":[{\"id\":\"p1\",\"name\":\"甲\"},{\"id\":\"p2\",\"status\":\"archived\"}],\"total\":2}");
        check(JsonLite.objectListField(listing, "projects").size() == 2, "object list field");

        boolean rejected = false;
        try {
            JsonLite.parseObject("{not json");
        } catch (IllegalArgumentException expected) {
            rejected = true;
        }
        check(rejected, "malformed json rejected");
    }

    private static void checkMarkdownHtml() {
        String html = MarkdownHtml.render("# 标题\n\n- 一项 **重点**\n\n```\n<script>alert(1)</script>\n```\n");
        check(html.contains("<h1>标题</h1>"), "markdown heading");
        check(html.contains("<li>一项 <b>重点</b></li>"), "markdown list + bold");
        check(html.contains("&lt;script&gt;"), "markdown code block escaped");
        check(!html.contains("<script>alert"), "no raw script tag");
    }

    // ------------------------------------------------------------ 登录流程

    private static void checkLoginFlow() throws Exception {
        AtomicReference<String> lastLoginBody = new AtomicReference<>();
        AtomicReference<String> validateAuthorization = new AtomicReference<>();
        AtomicInteger loginCount = new AtomicInteger();

        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/api/auth/login", exchange -> {
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            lastLoginBody.set(body);
            loginCount.incrementAndGet();
            boolean wrongPassword = body.contains("wrong");
            respondJson(exchange, wrongPassword ? 401 : 200,
                    wrongPassword ? "{\"error\":\"invalid credentials\"}" : "{\"token\":\"test-token\"}");
        });
        server.createContext("/api/auth/validate", exchange -> {
            validateAuthorization.set(exchange.getRequestHeaders().getFirst("Authorization"));
            respondJson(exchange, 200, "{}");
        });
        server.start();
        try {
            PanghuSecApiClient client = new PanghuSecApiClient();
            String base = "http://127.0.0.1:" + server.getAddress().getPort();

            for (String username : new String[]{"admin", "analyst", "研究员\"\\"}) {
                String password = "  p\"\\\n密码  ";
                String token = client.loginAndValidate(new PanghuSecApiClient.Endpoint(
                        base, " " + username + " ", password));
                check("test-token".equals(token), "login token for " + username);
                Map<String, Object> sent = JsonLite.parseObject(lastLoginBody.get());
                check(username.equals(JsonLite.stringField(sent, "username")), "username trimmed + escaped");
                check(password.equals(JsonLite.stringField(sent, "password")), "password sent verbatim");
                check("Bearer test-token".equals(validateAuthorization.get()), "validate carries bearer token");
            }

            int loginsBefore = loginCount.get();
            for (String username : new String[]{"", "  ", "𠮷".repeat(65)}) {
                try {
                    client.loginAndValidate(new PanghuSecApiClient.Endpoint(base, username, "x"));
                    throw new AssertionError("invalid username accepted: [" + username + "]");
                } catch (IOException expected) {
                    check(expected.getMessage().contains("Username is required"),
                            "username validation message");
                }
            }
            check(loginCount.get() == loginsBefore, "invalid username never reaches server");

            validateAuthorization.set(null);
            try {
                client.loginAndValidate(new PanghuSecApiClient.Endpoint(base, "admin", "wrong"));
                throw new AssertionError("wrong password accepted");
            } catch (IOException expected) {
                check(expected.getMessage().contains("invalid credentials"),
                        "server error preserved");
            }
            check(validateAuthorization.get() == null, "failed login does not validate");
        } finally {
            server.stop(0);
        }
    }

    private static void respondJson(HttpExchange exchange, int status, String json) throws IOException {
        byte[] body = json.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "application/json");
        exchange.sendResponseHeaders(status, body.length);
        exchange.getResponseBody().write(body);
        exchange.close();
    }

    // ------------------------------------------------------------ 界面账号切换

    private static void checkPanelAccountSwitch() throws Exception {
        SwingUtilities.invokeAndWait(() -> {
            try {
                PanghuSecPanel panel = new PanghuSecPanel(new PanghuSecApiClient());
                check("admin".equals(panel.currentEndpoint().username), "default username is admin");

                Field tokenField = PanghuSecPanel.class.getDeclaredField("tokenRef");
                tokenField.setAccessible(true);
                @SuppressWarnings("unchecked")
                AtomicReference<String> token = (AtomicReference<String>) tokenField.get(panel);
                token.set("old-session");

                Field usernameField = PanghuSecPanel.class.getDeclaredField("usernameField");
                usernameField.setAccessible(true);
                ((JTextField) usernameField.get(panel)).setText("analyst");

                check(panel.token().isEmpty(), "account switch clears cached token");
                check("analyst".equals(panel.currentEndpoint().username), "UI username reaches endpoint");
            } catch (ReflectiveOperationException e) {
                throw new RuntimeException(e);
            }
        });
    }
}
