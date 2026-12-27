package burp;

import java.awt.BorderLayout;
import java.awt.CardLayout;
import java.awt.Color;
import java.awt.Component;
import java.awt.Dimension;
import java.awt.FlowLayout;
import java.awt.Font;
import java.awt.Graphics;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.Toolkit;
import java.awt.datatransfer.StringSelection;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import javax.swing.BorderFactory;
import javax.swing.BoxLayout;
import javax.swing.DefaultListModel;
import javax.swing.Icon;
import javax.swing.JButton;
import javax.swing.JCheckBox;
import javax.swing.JEditorPane;
import javax.swing.JLabel;
import javax.swing.JList;
import javax.swing.JPanel;
import javax.swing.JPasswordField;
import javax.swing.JScrollBar;
import javax.swing.JScrollPane;
import javax.swing.JSplitPane;
import javax.swing.JTabbedPane;
import javax.swing.JTextArea;
import javax.swing.JTextField;
import javax.swing.JToggleButton;
import javax.swing.ListCellRenderer;
import javax.swing.ListSelectionModel;
import javax.swing.ScrollPaneConstants;
import javax.swing.SwingUtilities;
import javax.swing.event.DocumentEvent;
import javax.swing.event.DocumentListener;

/**
 * Burp 顶部的 PanghuSec 标签页。
 *
 * <p>布局分三块：顶部连接栏（Host/Port/HTTPS/账号 + Validate 与运行控制）、
 * 左侧运行历史（可按标题搜索）、右侧输出区（可折叠的 Progress、Final
 * Response 原文/Markdown 双视图，以及该次的 Request/Response 原文）。
 *
 * <p>每条运行记录的数据（进度、最终回复、原始报文、状态、conversationId）
 * 存在 {@link RunRecord} 里，界面只是当前选中记录的投影；流式事件从
 * 工作线程进来时先写记录，选中中的记录再同步刷到界面。用户上拉阅读时
 * 不抢滚动条：只有原本贴着底部才跟随滚动。
 *
 * <p>连接信息或凭据一旦改动，缓存的 token 立即作废，必须重新 Validate，
 * 避免拿旧账号的 token 打新地址。密码只留在密码框里，不落盘。
 */
final class PanghuSecPanel implements ITab {

    /** 距底部在此像素内视为“贴着底部”，新内容到达时跟随滚动。 */
    private static final int FOLLOW_THRESHOLD_PX = 48;

    private final PanghuSecApiClient client;
    private final JPanel root = new JPanel(new BorderLayout());

    // 连接栏
    private final JTextField hostField = new JTextField("127.0.0.1", 14);
    private final JTextField portField = new JTextField("8080", 6);
    private final JCheckBox httpsBox = new JCheckBox("HTTPS", true);
    private final JTextField usernameField = new JTextField("admin", 10);
    private final JPasswordField passwordField = new JPasswordField(12);
    private final JButton validateButton = new JButton("Validate");
    private final JLabel statusLabel = new JLabel("Not validated");

    // 运行控制与视图选项
    private final JButton stopButton = new JButton("Stop");
    private final JButton copyButton = new JButton("Copy");
    private final JButton clearButton = new JButton("Clear Output");
    private final JCheckBox debugBox = new JCheckBox("Show debug events", false);
    private final JCheckBox markdownBox = new JCheckBox("Render Markdown", true);

    // 历史侧栏
    private final JTextField searchField = new JTextField();
    private final DefaultListModel<RunRecord> visibleRuns = new DefaultListModel<>();
    private final JList<RunRecord> runList = new JList<>(visibleRuns);
    private final JButton clearAllButton = new JButton("Clear All");

    // 输出区
    private final JToggleButton progressToggle = new JToggleButton("Progress ▾", true);
    private final JTextArea progressArea = readOnlyArea();
    private final JTextArea finalArea = readOnlyArea();
    private final JEditorPane markdownPane = new JEditorPane("text/html", "");
    private final CardLayout finalCards = new CardLayout();
    private final JPanel finalCardPanel = new JPanel(finalCards);
    private final CardLayout progressCards = new CardLayout();
    private final JPanel progressCardPanel = new JPanel(progressCards);
    private final JTextArea requestArea = readOnlyArea();
    private final JTextArea responseArea = readOnlyArea();
    private final JTabbedPane detailTabs = new JTabbedPane();
    private JScrollPane progressScroll;
    private JScrollPane finalScroll;

    // 状态
    private final AtomicReference<String> tokenRef = new AtomicReference<>("");
    private final AtomicReference<Thread> validateThread = new AtomicReference<>();
    private final Map<String, RunRecord> runsById = new LinkedHashMap<>();
    private final AtomicInteger runSequence = new AtomicInteger(1);
    private volatile String selectedRunId;

    PanghuSecPanel(PanghuSecApiClient client) {
        this.client = client;
        root.add(buildConnectionBar(), BorderLayout.NORTH);
        root.add(buildWorkspace(), BorderLayout.CENTER);
        wireConnectionBar();
        wireRunControls();
        wireHistory();
    }

    // ------------------------------------------------------------ ITab

    @Override
    public String getTabCaption() {
        return "PanghuSec";
    }

    @Override
    public Component getUiComponent() {
        return root;
    }

    // ------------------------------------------------------------ 对外接口（BurpExtender 用）

    /** 按当前界面填写值组装连接配置。 */
    PanghuSecApiClient.Endpoint currentEndpoint() {
        String scheme = httpsBox.isSelected() ? "https" : "http";
        String baseUrl = scheme + "://" + hostField.getText().trim() + ":" + portField.getText().trim();
        return new PanghuSecApiClient.Endpoint(baseUrl, usernameField.getText(),
                new String(passwordField.getPassword()));
    }

    String token() {
        return tokenRef.get();
    }

    boolean showDebugEvents() {
        return debugBox.isSelected();
    }

    /** 新建一条运行记录并选中它，返回记录 id。 */
    String beginRun(String title, String meta, IHttpRequestResponse message) {
        RunRecord record = new RunRecord("run_" + runSequence.getAndIncrement(), title, meta);
        if (message != null) {
            record.requestRaw = rawText(message.getRequest());
            record.responseRaw = rawText(message.getResponse());
        }
        synchronized (runsById) {
            runsById.put(record.id, record);
        }
        SwingUtilities.invokeLater(() -> {
            refreshVisibleRuns();
            selectRun(record.id);
        });
        return record.id;
    }

    void appendProgress(String runId, String text) {
        RunRecord record = lookup(runId);
        if (record == null || text == null) {
            return;
        }
        synchronized (record) {
            record.progress.append(text);
        }
        if (runId.equals(selectedRunId)) {
            SwingUtilities.invokeLater(() -> appendFollowing(progressArea, progressScroll, text));
        }
    }

    void appendFinal(String runId, String text) {
        RunRecord record = lookup(runId);
        if (record == null || text == null) {
            return;
        }
        synchronized (record) {
            record.finalText.append(text);
        }
        if (runId.equals(selectedRunId)) {
            SwingUtilities.invokeLater(() -> appendFollowing(finalArea, finalScroll, text));
        }
    }

    /** 服务端给出的完整最终回复，Markdown 视图以它为准。 */
    void setFinalResponse(String runId, String text) {
        RunRecord record = lookup(runId);
        if (record == null) {
            return;
        }
        synchronized (record) {
            record.finalResponse = text == null ? "" : text;
        }
        if (runId.equals(selectedRunId)) {
            SwingUtilities.invokeLater(this::refreshFinalView);
        }
    }

    void setRunStatus(String runId, String status) {
        RunRecord record = lookup(runId);
        if (record == null) {
            return;
        }
        synchronized (record) {
            record.status = status;
        }
        SwingUtilities.invokeLater(runList::repaint);
    }

    void setConversationId(String runId, String conversationId) {
        RunRecord record = lookup(runId);
        if (record == null) {
            return;
        }
        synchronized (record) {
            record.conversationId = conversationId == null ? "" : conversationId;
        }
    }

    // ------------------------------------------------------------ 界面搭建

    private JPanel buildConnectionBar() {
        JPanel bar = new JPanel();
        bar.setLayout(new BoxLayout(bar, BoxLayout.Y_AXIS));
        bar.setBorder(BorderFactory.createEmptyBorder(4, 6, 4, 6));

        httpsBox.setToolTipText("Use https:// for PanghuSec (self-signed certs are trusted automatically)");
        JPanel connectionRow = new JPanel(new FlowLayout(FlowLayout.LEFT, 8, 2));
        connectionRow.add(new JLabel("Host"));
        connectionRow.add(hostField);
        connectionRow.add(new JLabel("Port"));
        connectionRow.add(portField);
        connectionRow.add(httpsBox);
        connectionRow.add(new JLabel("Username"));
        connectionRow.add(usernameField);
        connectionRow.add(new JLabel("Password"));
        connectionRow.add(passwordField);
        connectionRow.add(validateButton);
        connectionRow.add(statusLabel);

        JPanel controlRow = new JPanel(new FlowLayout(FlowLayout.LEFT, 8, 2));
        controlRow.add(stopButton);
        controlRow.add(copyButton);
        controlRow.add(clearButton);
        controlRow.add(debugBox);
        controlRow.add(markdownBox);

        bar.add(connectionRow);
        bar.add(controlRow);
        return bar;
    }

    private JSplitPane buildWorkspace() {
        JSplitPane split = new JSplitPane(JSplitPane.HORIZONTAL_SPLIT, buildHistory(), buildDetail());
        split.setResizeWeight(0.25);
        split.setBorder(null);
        return split;
    }

    private JPanel buildHistory() {
        runList.setSelectionMode(ListSelectionModel.SINGLE_SELECTION);
        runList.setFont(new Font(Font.SANS_SERIF, Font.PLAIN, 12));
        runList.setCellRenderer(new RunCellRenderer());

        JLabel heading = new JLabel("Test History");
        heading.setBorder(BorderFactory.createEmptyBorder(6, 8, 6, 8));
        searchField.setToolTipText("Search runs (title)");

        JPanel top = new JPanel(new BorderLayout(8, 6));
        top.setBorder(BorderFactory.createEmptyBorder(0, 8, 0, 8));
        top.add(heading, BorderLayout.NORTH);
        top.add(searchField, BorderLayout.SOUTH);

        JScrollPane listScroll = new JScrollPane(runList);
        listScroll.setBorder(BorderFactory.createTitledBorder("Runs"));

        JPanel bottom = new JPanel(new FlowLayout(FlowLayout.LEFT, 8, 6));
        bottom.add(clearAllButton);

        JPanel history = new JPanel(new BorderLayout());
        history.add(top, BorderLayout.NORTH);
        history.add(listScroll, BorderLayout.CENTER);
        history.add(bottom, BorderLayout.SOUTH);
        history.setPreferredSize(new Dimension(320, 200));
        return history;
    }

    private JTabbedPane buildDetail() {
        markdownPane.setEditable(false);
        markdownPane.putClientProperty(JEditorPane.HONOR_DISPLAY_PROPERTIES, Boolean.TRUE);
        markdownPane.setFont(new Font(Font.SANS_SERIF, Font.PLAIN, 12));
        markdownPane.setBackground(Color.WHITE);

        finalScroll = verticalScroll(finalArea);
        finalCardPanel.add(finalScroll, "raw");
        finalCardPanel.add(new JScrollPane(markdownPane), "md");

        JPanel header = new JPanel(new FlowLayout(FlowLayout.LEFT, 8, 0));
        header.setBorder(BorderFactory.createEmptyBorder(6, 8, 6, 8));
        header.add(progressToggle);

        JPanel output = new JPanel(new BorderLayout());
        output.add(header, BorderLayout.NORTH);
        output.add(buildOutputSplit(), BorderLayout.CENTER);

        detailTabs.addTab("Output", output);
        detailTabs.addTab("Request", verticalScroll(requestArea));
        detailTabs.addTab("Response", verticalScroll(responseArea));
        return detailTabs;
    }

    private JSplitPane buildOutputSplit() {
        progressScroll = verticalScroll(progressArea);
        progressScroll.setBorder(BorderFactory.createTitledBorder("Progress"));
        progressCardPanel.add(progressScroll, "show");
        progressCardPanel.add(new JPanel(), "hide");
        progressCards.show(progressCardPanel, "show");

        JPanel finalPanel = new JPanel(new BorderLayout());
        finalPanel.setBorder(BorderFactory.createTitledBorder("Final Response"));
        finalPanel.add(finalCardPanel, BorderLayout.CENTER);

        JSplitPane split = new JSplitPane(JSplitPane.VERTICAL_SPLIT, progressCardPanel, finalPanel);
        split.setResizeWeight(0.15);
        split.setBorder(null);
        split.setDividerSize(6);
        split.setDividerLocation(140);

        int[] rememberedDivider = {140};
        progressToggle.addActionListener(e -> {
            boolean show = progressToggle.isSelected();
            progressToggle.setText(show ? "Progress ▾" : "Progress ▸");
            progressCards.show(progressCardPanel, show ? "show" : "hide");
            if (show) {
                split.setDividerSize(6);
                split.setDividerLocation(rememberedDivider[0] > 0 ? rememberedDivider[0] : 140);
            } else {
                if (split.getDividerLocation() > 0) {
                    rememberedDivider[0] = split.getDividerLocation();
                }
                split.setDividerLocation(0);
                split.setDividerSize(0);
            }
            split.revalidate();
            split.repaint();
        });
        return split;
    }

    private static JTextArea readOnlyArea() {
        JTextArea area = new JTextArea();
        area.setEditable(false);
        area.setLineWrap(true);
        area.setWrapStyleWord(true);
        area.setFont(new Font(Font.MONOSPACED, Font.PLAIN, 12));
        return area;
    }

    private static JScrollPane verticalScroll(JTextArea area) {
        JScrollPane scroll = new JScrollPane(area);
        scroll.setHorizontalScrollBarPolicy(ScrollPaneConstants.HORIZONTAL_SCROLLBAR_NEVER);
        scroll.getVerticalScrollBar().setUnitIncrement(16);
        return scroll;
    }

    // ------------------------------------------------------------ 交互接线

    private void wireConnectionBar() {
        DocumentListener credentialsChanged = new DocumentListener() {
            @Override
            public void insertUpdate(DocumentEvent e) {
                invalidateToken();
            }

            @Override
            public void removeUpdate(DocumentEvent e) {
                invalidateToken();
            }

            @Override
            public void changedUpdate(DocumentEvent e) {
                invalidateToken();
            }
        };
        for (JTextField field : new JTextField[]{hostField, portField, usernameField, passwordField}) {
            field.getDocument().addDocumentListener(credentialsChanged);
        }
        httpsBox.addActionListener(e -> invalidateToken());

        validateButton.addActionListener(e -> {
            if (validateThread.get() != null) {
                cancelValidation();
            } else {
                startValidation();
            }
        });
    }

    private void invalidateToken() {
        if (!tokenRef.get().isEmpty()) {
            tokenRef.set("");
            statusLabel.setText("Connection changed — please Validate again");
        }
    }

    private void setConnectionEditable(boolean editable) {
        hostField.setEnabled(editable);
        portField.setEnabled(editable);
        httpsBox.setEnabled(editable);
        usernameField.setEnabled(editable);
        passwordField.setEnabled(editable);
    }

    private void startValidation() {
        PanghuSecApiClient.Endpoint endpoint = currentEndpoint();
        tokenRef.set("");
        setConnectionEditable(false);
        validateButton.setText("Cancel");
        statusLabel.setText("Validating...");
        noteInProgress("[*] Validating connection... (max ~10s; click Cancel or Stop to abort)\n");

        Thread worker = new Thread(() -> {
            try {
                String token = client.loginAndValidate(endpoint);
                if (!Thread.currentThread().isInterrupted()) {
                    tokenRef.set(token);
                    SwingUtilities.invokeLater(() -> statusLabel.setText("OK (token saved)"));
                    noteInProgress("[*] Validation OK.\n");
                }
            } catch (Exception ex) {
                tokenRef.set("");
                if (Thread.currentThread().isInterrupted()) {
                    SwingUtilities.invokeLater(() -> statusLabel.setText("Cancelled"));
                    noteInProgress("[*] Validation cancelled.\n");
                } else {
                    SwingUtilities.invokeLater(() -> statusLabel.setText("Failed: " + ex.getMessage()));
                    noteInProgress("[*] Validation failed: " + ex.getMessage() + "\n");
                }
            } finally {
                validateThread.set(null);
                SwingUtilities.invokeLater(() -> {
                    setConnectionEditable(true);
                    validateButton.setText("Validate");
                });
            }
        }, "PanghuSec-Validate");
        worker.setDaemon(true);
        validateThread.set(worker);
        worker.start();
    }

    private void cancelValidation() {
        client.abortCurrent();
        Thread worker = validateThread.get();
        if (worker != null) {
            worker.interrupt();
        }
        statusLabel.setText("Cancelling...");
    }

    private void wireRunControls() {
        stopButton.addActionListener(e -> stopSelectedRun());

        copyButton.addActionListener(e -> {
            String tab = detailTabs.getTitleAt(detailTabs.getSelectedIndex());
            String text;
            if ("Request".equals(tab)) {
                text = requestArea.getText();
            } else if ("Response".equals(tab)) {
                text = responseArea.getText();
            } else {
                text = finalArea.getText();
            }
            Toolkit.getDefaultToolkit().getSystemClipboard()
                    .setContents(new StringSelection(text == null ? "" : text), null);
        });

        clearButton.addActionListener(e -> {
            RunRecord record = lookup(selectedRunId);
            if (record != null) {
                synchronized (record) {
                    record.progress.setLength(0);
                    record.finalText.setLength(0);
                    record.finalResponse = "";
                }
            }
            progressArea.setText("");
            finalArea.setText("");
            markdownPane.setText("");
            refreshFinalView();
        });

        markdownBox.addActionListener(e -> refreshFinalView());
    }

    /**
     * Stop 的优先级：正在 Validate 先取消验证；有流式连接在跑直接断开；
     * 否则凭 conversationId 请求后端取消（流已断但任务可能还在服务端跑）。
     */
    private void stopSelectedRun() {
        if (validateThread.get() != null) {
            cancelValidation();
            return;
        }
        String runId = selectedRunId;
        if (runId == null) {
            return;
        }
        if (client.hasCurrentRequest()) {
            client.abortCurrent();
            appendProgress(runId, "\n[info] Stream stopped.\n");
            setRunStatus(runId, "cancelled");
            return;
        }
        RunRecord record = lookup(runId);
        if (record == null) {
            return;
        }
        String conversationId;
        synchronized (record) {
            conversationId = record.conversationId;
        }
        if (token().trim().isEmpty()) {
            appendProgress(runId, "\n[error] Not validated.\n");
            return;
        }
        if (conversationId.trim().isEmpty()) {
            appendProgress(runId,
                    "\n[info] conversationId not available yet (wait for the server to create the session).\n");
            return;
        }
        stopButton.setEnabled(false);
        PanghuSecApiClient.Endpoint endpoint = currentEndpoint();
        String token = token();
        Thread worker = new Thread(() -> {
            try {
                client.cancelConversation(endpoint.baseUrl, token, conversationId);
                appendProgress(runId, "\n[info] Cancel requested.\n");
                setRunStatus(runId, "cancelling");
            } catch (Exception ex) {
                appendProgress(runId, "\n[error] Cancel failed: " + ex.getMessage() + "\n");
            } finally {
                SwingUtilities.invokeLater(() -> stopButton.setEnabled(true));
            }
        }, "PanghuSec-Cancel");
        worker.setDaemon(true);
        worker.start();
    }

    private void wireHistory() {
        runList.addListSelectionListener(e -> {
            if (!e.getValueIsAdjusting()) {
                RunRecord selected = runList.getSelectedValue();
                if (selected != null) {
                    showRun(selected.id);
                }
            }
        });
        searchField.getDocument().addDocumentListener(new DocumentListener() {
            @Override
            public void insertUpdate(DocumentEvent e) {
                refreshVisibleRuns();
            }

            @Override
            public void removeUpdate(DocumentEvent e) {
                refreshVisibleRuns();
            }

            @Override
            public void changedUpdate(DocumentEvent e) {
                refreshVisibleRuns();
            }
        });
        clearAllButton.addActionListener(e -> {
            synchronized (runsById) {
                runsById.clear();
            }
            selectedRunId = null;
            visibleRuns.clear();
            progressArea.setText("");
            finalArea.setText("");
            markdownPane.setText("");
            requestArea.setText("");
            responseArea.setText("");
            refreshFinalView();
        });
    }

    // ------------------------------------------------------------ 记录与视图同步

    private RunRecord lookup(String runId) {
        if (runId == null) {
            return null;
        }
        synchronized (runsById) {
            return runsById.get(runId);
        }
    }

    /** 按搜索词重建可见列表；保持原选中记录（仍可见时）。 */
    private void refreshVisibleRuns() {
        String query = searchField.getText().trim().toLowerCase();
        List<RunRecord> all;
        synchronized (runsById) {
            all = new ArrayList<>(runsById.values());
        }
        visibleRuns.clear();
        for (RunRecord record : all) {
            if (query.isEmpty() || record.title.toLowerCase().contains(query)) {
                visibleRuns.addElement(record);
            }
        }
        if (selectedRunId != null) {
            for (int i = 0; i < visibleRuns.size(); i++) {
                if (visibleRuns.get(i).id.equals(selectedRunId)) {
                    runList.setSelectedIndex(i);
                    return;
                }
            }
        }
    }

    private void selectRun(String runId) {
        for (int i = 0; i < visibleRuns.size(); i++) {
            if (visibleRuns.get(i).id.equals(runId)) {
                runList.setSelectedIndex(i);
                break;
            }
        }
        showRun(runId);
    }

    /** 把一条记录的全部内容投影到右侧输出区。 */
    private void showRun(String runId) {
        RunRecord record = lookup(runId);
        if (record == null) {
            return;
        }
        selectedRunId = runId;
        String progress;
        String finalText;
        synchronized (record) {
            progress = record.progress.toString();
            finalText = record.finalText.toString();
        }
        progressArea.setText(progress);
        finalArea.setText(finalText);
        requestArea.setText(record.requestRaw);
        responseArea.setText(record.responseRaw);
        scrollToBottom(progressScroll);
        scrollToBottom(finalScroll);
        refreshFinalView();
    }

    /**
     * Final 区在原文与 Markdown 间切换：流式输出期间用原文（增量追加），
     * 拿到完整最终回复且勾选 Render Markdown 时切到渲染视图。
     */
    private void refreshFinalView() {
        RunRecord record = lookup(selectedRunId);
        String finalResponse = "";
        if (record != null) {
            synchronized (record) {
                finalResponse = record.finalResponse;
            }
        }
        if (!markdownBox.isSelected() || finalResponse.trim().isEmpty()) {
            finalCards.show(finalCardPanel, "raw");
            return;
        }
        markdownPane.setText(MarkdownHtml.render(finalResponse));
        markdownPane.setCaretPosition(0);
        finalCards.show(finalCardPanel, "md");
    }

    /** 验证日志没有对应运行记录时，直接写进当前 Progress 区。 */
    private void noteInProgress(String text) {
        String runId = selectedRunId;
        if (runId != null && lookup(runId) != null) {
            appendProgress(runId, text);
        } else {
            SwingUtilities.invokeLater(() -> appendFollowing(progressArea, progressScroll, text));
        }
    }

    /** 追加文本；原本贴着底部才跟随滚动，否则保持用户正在看的位置。 */
    private static void appendFollowing(JTextArea area, JScrollPane scroll, String text) {
        JScrollBar bar = scroll != null ? scroll.getVerticalScrollBar() : null;
        boolean follow = bar == null
                || bar.getValue() >= Math.max(0, bar.getMaximum() - bar.getVisibleAmount()) - FOLLOW_THRESHOLD_PX;
        int position = bar != null ? bar.getValue() : 0;
        area.append(text);
        if (bar != null) {
            bar.setValue(follow ? bar.getMaximum() : position);
        }
    }

    private static void scrollToBottom(JScrollPane scroll) {
        if (scroll != null) {
            JScrollBar bar = scroll.getVerticalScrollBar();
            bar.setValue(bar.getMaximum());
        }
    }

    private static String rawText(byte[] raw) {
        return raw == null || raw.length == 0 ? "" : new String(raw, StandardCharsets.ISO_8859_1);
    }

    // ------------------------------------------------------------ 运行记录

    private static final class RunRecord {
        final String id;
        final String title;
        final String meta;
        final StringBuilder progress = new StringBuilder();
        final StringBuilder finalText = new StringBuilder();
        String status = "running";
        String conversationId = "";
        String requestRaw = "";
        String responseRaw = "";
        String finalResponse = "";

        RunRecord(String id, String title, String meta) {
            this.id = id;
            this.title = title;
            this.meta = meta;
        }
    }

    private static Color statusColor(String status) {
        if (status == null) {
            return Color.GRAY;
        }
        switch (status) {
            case "running":
                return new Color(33, 150, 243);
            case "done":
                return new Color(76, 175, 80);
            case "error":
                return new Color(244, 67, 54);
            case "cancelled":
            case "cancelling":
                return new Color(255, 152, 0);
            default:
                return Color.GRAY;
        }
    }

    /** 状态圆点图标，颜色随运行状态变化。 */
    private static final class StatusDot implements Icon {
        private Color color = Color.GRAY;

        @Override
        public int getIconWidth() {
            return 10;
        }

        @Override
        public int getIconHeight() {
            return 10;
        }

        @Override
        public void paintIcon(Component component, Graphics graphics, int x, int y) {
            Graphics2D g2 = (Graphics2D) graphics.create();
            try {
                g2.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
                g2.setColor(color);
                g2.fillOval(x, y, getIconWidth(), getIconHeight());
            } finally {
                g2.dispose();
            }
        }
    }

    /** 历史列表行：状态圆点 + 标题 + “模式 · 状态”副行。 */
    private static final class RunCellRenderer extends JPanel implements ListCellRenderer<RunRecord> {
        private final StatusDot dot = new StatusDot();
        private final JLabel titleLabel = new JLabel();
        private final JLabel metaLabel = new JLabel();

        RunCellRenderer() {
            super(new BorderLayout(8, 0));
            setBorder(BorderFactory.createEmptyBorder(6, 8, 6, 8));
            setOpaque(true);

            JLabel dotLabel = new JLabel(dot);
            JPanel text = new JPanel();
            text.setLayout(new BoxLayout(text, BoxLayout.Y_AXIS));
            text.setOpaque(false);
            titleLabel.setFont(titleLabel.getFont().deriveFont(Font.BOLD));
            metaLabel.setFont(metaLabel.getFont().deriveFont(Font.PLAIN, 11f));
            text.add(titleLabel);
            text.add(metaLabel);

            add(dotLabel, BorderLayout.WEST);
            add(text, BorderLayout.CENTER);
        }

        @Override
        public Component getListCellRendererComponent(JList<? extends RunRecord> list, RunRecord value,
                                                      int index, boolean isSelected, boolean cellHasFocus) {
            String title = value != null ? value.title : "";
            if (title.length() > 80) {
                title = title.substring(0, 77) + "...";
            }
            String status = "running";
            if (value != null) {
                synchronized (value) {
                    status = value.status;
                }
            }
            titleLabel.setText(title);
            metaLabel.setText((value != null ? value.meta : "") + " · " + status);
            dot.color = statusColor(status);

            if (isSelected) {
                setBackground(list.getSelectionBackground());
                titleLabel.setForeground(list.getSelectionForeground());
                metaLabel.setForeground(list.getSelectionForeground());
            } else {
                setBackground(list.getBackground());
                titleLabel.setForeground(list.getForeground());
                metaLabel.setForeground(new Color(102, 102, 102));
            }
            return this;
        }
    }
}
