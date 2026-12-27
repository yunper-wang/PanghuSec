package burp;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * 与 PanghuSec 后端建立连接的入口。
 *
 * <p>PanghuSec 本地部署默认开启 TLS 且多为自签证书，用户在 Burp 里逐个导入
 * 证书不现实，因此本扩展对<b>自己发起的</b>连接放宽证书校验：信任任意证书、
 * 不核对主机名。放宽只作用于单条连接对象，不改 JVM 全局默认，Burp 自身
 * 和其它扩展的 TLS 行为不受影响。
 *
 * <p>代价是这条通道不防中间人，只适合连自己可控的 PanghuSec 实例
 * （本机或内网）。README 里对此有明示。
 */
final class PanghuSecTls {

    private PanghuSecTls() {
    }

    /** 懒初始化的信任任意证书的 socket 工厂，整个扩展共用一份。 */
    private static volatile SSLSocketFactory permissiveFactory;

    private static final HostnameVerifier ACCEPT_ANY_HOST = (hostname, session) -> true;

    /**
     * 打开一条到 PanghuSec 的连接并套用超时。
     *
     * @param connectTimeoutMs TCP 建连超时（毫秒）
     * @param readTimeoutMs    读超时（毫秒）；SSE 长连接传 0 表示不设读超时
     */
    static HttpURLConnection open(URL url, int connectTimeoutMs, int readTimeoutMs) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        connection.setConnectTimeout(connectTimeoutMs);
        connection.setReadTimeout(readTimeoutMs);
        if (connection instanceof HttpsURLConnection) {
            HttpsURLConnection https = (HttpsURLConnection) connection;
            // 包一层带超时的工厂：裸 HttpsURLConnection 在握手阶段可能
            // 长时间挂起，连接/读超时不一定生效。
            https.setSSLSocketFactory(new TimeoutSocketFactory(permissiveFactory(), connectTimeoutMs, readTimeoutMs));
            https.setHostnameVerifier(ACCEPT_ANY_HOST);
        }
        return connection;
    }

    private static SSLSocketFactory permissiveFactory() {
        SSLSocketFactory factory = permissiveFactory;
        if (factory != null) {
            return factory;
        }
        synchronized (PanghuSecTls.class) {
            if (permissiveFactory == null) {
                permissiveFactory = buildPermissiveFactory();
            }
            return permissiveFactory;
        }
    }

    private static SSLSocketFactory buildPermissiveFactory() {
        X509TrustManager trustAnything = new X509TrustManager() {
            @Override
            public X509Certificate[] getAcceptedIssuers() {
                return new X509Certificate[0];
            }

            @Override
            public void checkClientTrusted(X509Certificate[] chain, String authType) {
                // 本地自签场景：不校验，见类注释。
            }

            @Override
            public void checkServerTrusted(X509Certificate[] chain, String authType) {
                // 本地自签场景：不校验，见类注释。
            }
        };
        try {
            SSLContext context = SSLContext.getInstance("TLS");
            context.init(null, new TrustManager[]{trustAnything}, new SecureRandom());
            return context.getSocketFactory();
        } catch (Exception e) {
            throw new IllegalStateException("无法初始化 PanghuSec TLS 连接工厂", e);
        }
    }

    /**
     * 给委托工厂产出的 socket 补上建连与读超时。
     * 需要先建裸 TCP 再套 TLS 的重载，手动按超时 connect 后交给委托工厂升级。
     */
    private static final class TimeoutSocketFactory extends SSLSocketFactory {
        private final SSLSocketFactory delegate;
        private final int connectTimeoutMs;
        private final int readTimeoutMs;

        TimeoutSocketFactory(SSLSocketFactory delegate, int connectTimeoutMs, int readTimeoutMs) {
            this.delegate = delegate;
            this.connectTimeoutMs = connectTimeoutMs;
            this.readTimeoutMs = readTimeoutMs;
        }

        @Override
        public String[] getDefaultCipherSuites() {
            return delegate.getDefaultCipherSuites();
        }

        @Override
        public String[] getSupportedCipherSuites() {
            return delegate.getSupportedCipherSuites();
        }

        @Override
        public Socket createSocket() throws IOException {
            return withReadTimeout(delegate.createSocket());
        }

        @Override
        public Socket createSocket(Socket socket, String host, int port, boolean autoClose) throws IOException {
            return withReadTimeout(delegate.createSocket(socket, host, port, autoClose));
        }

        @Override
        public Socket createSocket(String host, int port) throws IOException {
            Socket plain = new Socket();
            plain.connect(new InetSocketAddress(host, port), connectTimeoutMs);
            return withReadTimeout(delegate.createSocket(plain, host, port, true));
        }

        @Override
        public Socket createSocket(String host, int port, java.net.InetAddress localHost, int localPort)
                throws IOException {
            Socket plain = new Socket();
            plain.bind(new InetSocketAddress(localHost, localPort));
            plain.connect(new InetSocketAddress(host, port), connectTimeoutMs);
            return withReadTimeout(delegate.createSocket(plain, host, port, true));
        }

        @Override
        public Socket createSocket(java.net.InetAddress host, int port) throws IOException {
            Socket plain = new Socket();
            plain.connect(new InetSocketAddress(host, port), connectTimeoutMs);
            return withReadTimeout(delegate.createSocket(plain, host.getHostName(), port, true));
        }

        @Override
        public Socket createSocket(java.net.InetAddress address, int port,
                                   java.net.InetAddress localAddress, int localPort) throws IOException {
            Socket plain = new Socket();
            plain.bind(new InetSocketAddress(localAddress, localPort));
            plain.connect(new InetSocketAddress(address, port), connectTimeoutMs);
            return withReadTimeout(delegate.createSocket(plain, address.getHostName(), port, true));
        }

        private Socket withReadTimeout(Socket socket) throws IOException {
            socket.setSoTimeout(readTimeoutMs);
            return socket;
        }
    }
}
