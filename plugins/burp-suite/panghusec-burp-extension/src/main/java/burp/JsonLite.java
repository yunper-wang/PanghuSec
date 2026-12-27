package burp;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * PanghuSec Burp 扩展自带的极小 JSON 读写工具。
 *
 * <p>扩展只与 PanghuSec 后端的少量端点打交道（登录、项目/角色列表、SSE 事件、
 * 证据导入），为此引入完整 JSON 库得不偿失：打包体积变大，还要处理 Burp
 * 类加载器里的依赖冲突。这里实现一个够用的递归下降解析器和配套的写出器。
 *
 * <p>解析结果的 Java 形态约定：
 * <ul>
 *   <li>object → {@code Map<String, Object>}（保持字段出现顺序）</li>
 *   <li>array → {@code List<Object>}</li>
 *   <li>string → {@link String}，true/false → {@link Boolean}</li>
 *   <li>number → {@link Double}（本扩展只读状态码等整数，调用方自行取整）</li>
 *   <li>null → {@code null}</li>
 * </ul>
 *
 * <p>解析失败时抛 {@link IllegalArgumentException} 并指出出错位置，调用方
 * 把它当作“服务端返回了非 JSON 内容”处理即可。
 */
final class JsonLite {

    private JsonLite() {
    }

    // ------------------------------------------------------------------ 读取

    /** 解析一段 JSON 文本；顶层不是 object 时返回空 Map，方便调用方统一取字段。 */
    static Map<String, Object> parseObject(String text) {
        Object value = parse(text);
        if (value instanceof Map) {
            @SuppressWarnings("unchecked")
            Map<String, Object> map = (Map<String, Object>) value;
            return map;
        }
        return new LinkedHashMap<>();
    }

    /** 解析任意 JSON 值。 */
    static Object parse(String text) {
        if (text == null) {
            throw new IllegalArgumentException("JSON text is null");
        }
        Cursor cursor = new Cursor(text);
        cursor.skipWhitespace();
        Object value = cursor.readValue();
        cursor.skipWhitespace();
        if (!cursor.atEnd()) {
            throw cursor.error("trailing characters after JSON value");
        }
        return value;
    }

    /** 从已解析的 object 里取字符串字段；缺失或类型不符时返回空串。 */
    static String stringField(Map<String, Object> object, String key) {
        if (object == null) {
            return "";
        }
        Object value = object.get(key);
        return value instanceof String ? (String) value : "";
    }

    /** 从已解析的 object 里取嵌套 object 字段；缺失或类型不符时返回空 Map。 */
    static Map<String, Object> objectField(Map<String, Object> object, String key) {
        if (object == null) {
            return new LinkedHashMap<>();
        }
        Object value = object.get(key);
        if (value instanceof Map) {
            @SuppressWarnings("unchecked")
            Map<String, Object> nested = (Map<String, Object>) value;
            return nested;
        }
        return new LinkedHashMap<>();
    }

    /** 从已解析的 object 里取 object 数组字段（如 projects / roles），非 object 元素跳过。 */
    static List<Map<String, Object>> objectListField(Map<String, Object> object, String key) {
        List<Map<String, Object>> out = new ArrayList<>();
        if (object == null) {
            return out;
        }
        Object value = object.get(key);
        if (value instanceof List) {
            for (Object item : (List<?>) value) {
                if (item instanceof Map) {
                    @SuppressWarnings("unchecked")
                    Map<String, Object> entry = (Map<String, Object>) item;
                    out.add(entry);
                }
            }
        }
        return out;
    }

    /** 从已解析的 object 里取布尔字段；缺失或类型不符时返回默认值。 */
    static boolean booleanField(Map<String, Object> object, String key, boolean fallback) {
        if (object == null) {
            return fallback;
        }
        Object value = object.get(key);
        return value instanceof Boolean ? (Boolean) value : fallback;
    }

    // ------------------------------------------------------------------ 写出

    /** 把 Map/List/String/Boolean/Number/null 形态的值写成紧凑 JSON。 */
    static String write(Object value) {
        StringBuilder out = new StringBuilder();
        writeValue(out, value);
        return out.toString();
    }

    /** 转义并加引号，得到一个 JSON 字符串字面量。 */
    static String quote(String text) {
        StringBuilder out = new StringBuilder();
        writeString(out, text == null ? "" : text);
        return out.toString();
    }

    private static void writeValue(StringBuilder out, Object value) {
        if (value == null) {
            out.append("null");
        } else if (value instanceof String) {
            writeString(out, (String) value);
        } else if (value instanceof Boolean || value instanceof Number) {
            out.append(value.toString());
        } else if (value instanceof Map) {
            out.append('{');
            boolean first = true;
            for (Map.Entry<?, ?> entry : ((Map<?, ?>) value).entrySet()) {
                if (!first) {
                    out.append(',');
                }
                first = false;
                writeString(out, String.valueOf(entry.getKey()));
                out.append(':');
                writeValue(out, entry.getValue());
            }
            out.append('}');
        } else if (value instanceof List) {
            out.append('[');
            boolean first = true;
            for (Object item : (List<?>) value) {
                if (!first) {
                    out.append(',');
                }
                first = false;
                writeValue(out, item);
            }
            out.append(']');
        } else {
            // 未知类型按字符串写出，避免调用方漏传类型时整包失败。
            writeString(out, String.valueOf(value));
        }
    }

    private static void writeString(StringBuilder out, String text) {
        out.append('"');
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            switch (c) {
                case '"':
                    out.append("\\\"");
                    break;
                case '\\':
                    out.append("\\\\");
                    break;
                case '\n':
                    out.append("\\n");
                    break;
                case '\r':
                    out.append("\\r");
                    break;
                case '\t':
                    out.append("\\t");
                    break;
                case '\b':
                    out.append("\\b");
                    break;
                case '\f':
                    out.append("\\f");
                    break;
                default:
                    if (c < 0x20) {
                        out.append(String.format("\\u%04x", (int) c));
                    } else {
                        out.append(c);
                    }
            }
        }
        out.append('"');
    }

    // ------------------------------------------------------------------ 解析器

    private static final class Cursor {
        private final String text;
        private int pos;

        Cursor(String text) {
            this.text = text;
        }

        boolean atEnd() {
            return pos >= text.length();
        }

        IllegalArgumentException error(String detail) {
            return new IllegalArgumentException(detail + " at offset " + pos);
        }

        void skipWhitespace() {
            while (pos < text.length()) {
                char c = text.charAt(pos);
                if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
                    pos++;
                } else {
                    return;
                }
            }
        }

        Object readValue() {
            if (atEnd()) {
                throw error("unexpected end of JSON");
            }
            char c = text.charAt(pos);
            switch (c) {
                case '{':
                    return readObject();
                case '[':
                    return readArray();
                case '"':
                    return readString();
                case 't':
                    expectLiteral("true");
                    return Boolean.TRUE;
                case 'f':
                    expectLiteral("false");
                    return Boolean.FALSE;
                case 'n':
                    expectLiteral("null");
                    return null;
                default:
                    return readNumber();
            }
        }

        private Map<String, Object> readObject() {
            Map<String, Object> map = new LinkedHashMap<>();
            pos++; // 吃掉 '{'
            skipWhitespace();
            if (consume('}')) {
                return map;
            }
            while (true) {
                skipWhitespace();
                if (atEnd() || text.charAt(pos) != '"') {
                    throw error("expected object key");
                }
                String key = readString();
                skipWhitespace();
                if (!consume(':')) {
                    throw error("expected ':' after object key");
                }
                skipWhitespace();
                map.put(key, readValue());
                skipWhitespace();
                if (consume('}')) {
                    return map;
                }
                if (!consume(',')) {
                    throw error("expected ',' or '}' in object");
                }
            }
        }

        private List<Object> readArray() {
            List<Object> list = new ArrayList<>();
            pos++; // 吃掉 '['
            skipWhitespace();
            if (consume(']')) {
                return list;
            }
            while (true) {
                skipWhitespace();
                list.add(readValue());
                skipWhitespace();
                if (consume(']')) {
                    return list;
                }
                if (!consume(',')) {
                    throw error("expected ',' or ']' in array");
                }
            }
        }

        private String readString() {
            StringBuilder out = new StringBuilder();
            pos++; // 吃掉开引号
            while (pos < text.length()) {
                char c = text.charAt(pos++);
                if (c == '"') {
                    return out.toString();
                }
                if (c != '\\') {
                    out.append(c);
                    continue;
                }
                if (pos >= text.length()) {
                    break;
                }
                char esc = text.charAt(pos++);
                switch (esc) {
                    case '"':
                        out.append('"');
                        break;
                    case '\\':
                        out.append('\\');
                        break;
                    case '/':
                        out.append('/');
                        break;
                    case 'b':
                        out.append('\b');
                        break;
                    case 'f':
                        out.append('\f');
                        break;
                    case 'n':
                        out.append('\n');
                        break;
                    case 'r':
                        out.append('\r');
                        break;
                    case 't':
                        out.append('\t');
                        break;
                    case 'u':
                        out.append(readUnicodeEscape());
                        break;
                    default:
                        throw error("unsupported escape \\" + esc);
                }
            }
            throw error("unterminated string");
        }

        private char readUnicodeEscape() {
            if (pos + 4 > text.length()) {
                throw error("truncated \\u escape");
            }
            String hex = text.substring(pos, pos + 4);
            pos += 4;
            try {
                return (char) Integer.parseInt(hex, 16);
            } catch (NumberFormatException e) {
                throw error("invalid \\u escape: " + hex);
            }
        }

        private Double readNumber() {
            int start = pos;
            while (pos < text.length()) {
                char c = text.charAt(pos);
                if ((c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E') {
                    pos++;
                } else {
                    break;
                }
            }
            if (start == pos) {
                throw error("expected a JSON value");
            }
            try {
                return Double.valueOf(text.substring(start, pos));
            } catch (NumberFormatException e) {
                throw error("invalid number");
            }
        }

        private void expectLiteral(String literal) {
            if (!text.startsWith(literal, pos)) {
                throw error("expected " + literal);
            }
            pos += literal.length();
        }

        private boolean consume(char expected) {
            if (pos < text.length() && text.charAt(pos) == expected) {
                pos++;
                return true;
            }
            return false;
        }
    }
}
