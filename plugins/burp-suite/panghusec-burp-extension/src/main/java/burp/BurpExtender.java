package burp;

import java.awt.Component;
import java.awt.GridLayout;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import javax.swing.JComboBox;
import javax.swing.JLabel;
import javax.swing.JMenuItem;
import javax.swing.JOptionPane;
import javax.swing.JPanel;
import javax.swing.JTextField;
import javax.swing.SwingUtilities;

/**
 * PanghuSec Burp Suite 扩展入口。
 *
 * <p>Burp 的旧版 Extender API 按约定加载 {@code burp.BurpExtender} 类，
 * 因此本类必须位于 {@code burp} 包且类名固定；扩展其余类同包放置，
 * 命名统一走 PanghuSec 口径。
 *
 * <p>职责只有三件：注册 PanghuSec 标签页与右键菜单、把选中的报文
 * 送去流式测试、把报文存入证据账本。连接与协议细节在
 * {@link PanghuSecApiClient}，界面状态在 {@link PanghuSecPanel}。
 *
 * <p>SSE 事件类型与 PanghuSec 后端 runtime 流式端点对齐：
 * conversation / progress / response_delta / response /
 * thinking_stream_delta / tool_call / tool_result /
 * hitl_interrupt / hitl_resumed / hitl_rejected / usage /
 * cancelled / error / timeout / done。
 */
public class BurpExtender implements IBurpExtender, IContextMenuFactory {

    private IBurpExtenderCallbacks callbacks;
    private IExtensionHelpers helpers;
    private PanghuSecPanel panel;
    private final PanghuSecApiClient client = new PanghuSecApiClient();
    private String lastInstruction = CapturedMessageText.DEFAULT_INSTRUCTION;

    @Override
    public void registerExtenderCallbacks(IBurpExtenderCallbacks callbacks) {
        this.callbacks = callbacks;
        this.helpers = callbacks.getHelpers();
        callbacks.setExtensionName("PanghuSec Extension");

        this.panel = new PanghuSecPanel(client);
        callbacks.addSuiteTab(panel);
        callbacks.registerContextMenuFactory(this);
        callbacks.printOutput("PanghuSec extension loaded.");
    }

    @Override
    public List<JMenuItem> createMenuItems(IContextMenuInvocation invocation) {
        List<JMenuItem> items = new ArrayList<>();

        JMenuItem sendItem = new JMenuItem("Send to PanghuSec (stream test)");
        sendItem.addActionListener(e -> {
            IHttpRequestResponse message = firstSelected(invocation);
            if (message != null) {
                sendForTest(message);
            }
        });
        items.add(sendItem);

        JMenuItem evidenceItem = new JMenuItem("Save to PanghuSec Evidence Ledger");
        evidenceItem.addActionListener(e -> {
            IHttpRequestResponse message = firstSelected(invocation);
            if (message != null) {
                saveAsEvidence(message);
            }
        });
        items.add(evidenceItem);

        return items;
    }

    private static IHttpRequestResponse firstSelected(IContextMenuInvocation invocation) {
        IHttpRequestResponse[] selected = invocation.getSelectedMessages();
        return selected == null || selected.length == 0 ? null : selected[0];
    }

    /** 未 Validate 时拦下并提示；已就绪返回 true。 */
    private boolean requireToken() {
        if (!panel.token().trim().isEmpty()) {
            return true;
        }
        JOptionPane.showMessageDialog(panel.getUiComponent(),
                "Please click Validate first to obtain a token.",
                "PanghuSec", JOptionPane.WARNING_MESSAGE);
        return false;
    }

    // ------------------------------------------------------------ 流式测试

    private void sendForTest(IHttpRequestResponse message) {
        if (!requireToken()) {
            return;
        }
        PanghuSecApiClient.Endpoint endpoint = panel.currentEndpoint();
        String token = panel.token();

        SendRequestDialog.Choices choices = SendRequestDialog.ask(
                panel.getUiComponent(), client, endpoint, token, lastInstruction);
        if (choices == null) {
            return;
        }
        lastInstruction = choices.instruction;

        String prompt = CapturedMessageText.instructionFor(helpers, message, choices.instruction);
        String title = CapturedMessageText.titleOf(helpers, message);
        String meta = choices.mode.label + " · " + (choices.role.isEmpty() ? "默认" : choices.role);
        String runId = panel.beginRun(title, meta, message);
        panel.appendProgress(runId, "\n[server] " + endpoint.baseUrl + "\n");
        if (!choices.projectId.isEmpty()) {
            panel.appendProgress(runId, "[project] " + choices.projectId + "\n");
        }
        panel.appendProgress(runId, "\n");

        client.streamChat(endpoint, token, prompt, choices.role, choices.projectId, choices.mode,
                new PanghuSecApiClient.StreamEvents() {
                    @Override
                    public void onEvent(String type, String text, Map<String, Object> event) {
                        handleStreamEvent(runId, type, text, event);
                    }

                    @Override
                    public void onFailure(String failure) {
                        boolean cancelled = failure != null
                                && failure.toLowerCase().contains("cancel");
                        panel.appendProgress(runId,
                                "\n[" + (cancelled ? "info" : "error") + "] " + failure + "\n");
                        panel.setRunStatus(runId, cancelled ? "cancelled" : "error");
                        callbacks.printError("PanghuSec stream error: " + failure);
                    }

                    @Override
                    public void onFinished() {
                        panel.appendProgress(runId, "\n\n[done]\n");
                        panel.setRunStatus(runId, "done");
                    }
                });
    }

    /**
     * 把一条 SSE 事件分发到运行记录：最终回复增量进 Final 区，
     * 其余进 Progress 区；工具/thinking 等细节只在勾选调试时展示。
     * conversation 事件的 conversationId 在 data 子对象里，
     * 记下来供 Stop 时调用取消端点。
     */
    private void handleStreamEvent(String runId, String type, String text, Map<String, Object> event) {
        String kind = type == null ? "" : type;
        String message = text == null ? "" : text;
        boolean debug = panel.showDebugEvents();

        switch (kind) {
            case "conversation": {
                String conversationId = JsonLite.stringField(
                        JsonLite.objectField(event, "data"), "conversationId");
                if (!conversationId.trim().isEmpty()) {
                    panel.setConversationId(runId, conversationId);
                }
                break;
            }
            case "response_delta":
                if (!message.isEmpty()) {
                    panel.appendFinal(runId, message);
                }
                break;
            case "response":
                // 完整最终回复：作为 Markdown 渲染的口径。
                panel.setFinalResponse(runId, message);
                break;
            case "progress":
                panel.appendProgress(runId, "\n[progress] " + message + "\n");
                panel.setRunStatus(runId, "running");
                break;
            case "thinking_stream_delta":
                if (debug && !message.isEmpty()) {
                    panel.appendProgress(runId, message);
                }
                break;
            case "tool_call":
            case "tool_result":
                if (debug && !message.isEmpty()) {
                    panel.appendProgress(runId, "\n[" + kind + "] " + message + "\n");
                }
                break;
            case "hitl_interrupt":
                panel.appendProgress(runId,
                        "\n[approval required] " + message
                                + "\n（请在 PanghuSec 网页端处理审批）\n");
                break;
            case "hitl_resumed":
            case "hitl_rejected":
                panel.appendProgress(runId, "\n[" + kind + "] " + message + "\n");
                break;
            case "cancelled":
                panel.appendProgress(runId, "\n[cancelled] " + message + "\n");
                panel.setRunStatus(runId, "cancelled");
                break;
            case "error":
            case "timeout":
                panel.appendProgress(runId, "\n[" + kind + "] " + message + "\n");
                panel.setRunStatus(runId, "error");
                break;
            case "usage":
            case "heartbeat":
            case "done":
                // usage/heartbeat 的 message 为空；done 由 onFinished 收尾。
                break;
            default:
                if (debug && !message.isEmpty()) {
                    panel.appendProgress(runId, "\n[" + kind + "] " + message + "\n");
                }
                break;
        }
    }

    // ------------------------------------------------------------ 证据账本

    private void saveAsEvidence(IHttpRequestResponse message) {
        if (message.getRequest() == null || !requireToken()) {
            return;
        }
        PanghuSecApiClient.Endpoint endpoint = panel.currentEndpoint();
        String token = panel.token();

        // 项目列表拉不到不阻塞存证据，退化为不绑定项目。
        List<PanghuSecApiClient.ProjectChoice> projects;
        try {
            projects = client.fetchProjects(endpoint, token);
        } catch (Exception ex) {
            projects = new ArrayList<>();
            projects.add(new PanghuSecApiClient.ProjectChoice("", "(无)"));
        }

        JComboBox<PanghuSecApiClient.ProjectChoice> projectBox =
                new JComboBox<>(projects.toArray(new PanghuSecApiClient.ProjectChoice[0]));
        JTextField noteField = new JTextField("Imported from Burp Suite", 28);
        JPanel form = new JPanel(new GridLayout(0, 1, 4, 4));
        form.add(new JLabel("Target Project:"));
        form.add(projectBox);
        form.add(new JLabel("Evidence Note (optional):"));
        form.add(noteField);

        int answer = JOptionPane.showConfirmDialog(panel.getUiComponent(), form,
                "Save HTTP Evidence to PanghuSec",
                JOptionPane.OK_CANCEL_OPTION, JOptionPane.PLAIN_MESSAGE);
        if (answer != JOptionPane.OK_OPTION) {
            return;
        }
        PanghuSecApiClient.ProjectChoice selected =
                (PanghuSecApiClient.ProjectChoice) projectBox.getSelectedItem();
        String projectId = selected != null ? selected.id : "";
        String note = noteField.getText();
        CapturedMessageText.EvidenceParts parts = CapturedMessageText.evidenceParts(helpers, message);
        Component parent = panel.getUiComponent();

        Thread worker = new Thread(() -> {
            try {
                String evidenceId = client.importEvidence(endpoint, token, parts, projectId, note);
                callbacks.printOutput("Saved Burp HTTP evidence to PanghuSec: " + evidenceId);
                SwingUtilities.invokeLater(() -> JOptionPane.showMessageDialog(parent,
                        "Saved to PanghuSec Evidence Ledger.\nEvidence ID: " + evidenceId,
                        "PanghuSec", JOptionPane.INFORMATION_MESSAGE));
            } catch (Exception ex) {
                callbacks.printError("Failed to import Burp evidence: " + ex.getMessage());
                SwingUtilities.invokeLater(() -> JOptionPane.showMessageDialog(parent,
                        "Failed to save evidence: " + ex.getMessage(),
                        "PanghuSec", JOptionPane.ERROR_MESSAGE));
            }
        }, "PanghuSec-ImportEvidence");
        worker.setDaemon(true);
        worker.start();
    }
}
