package burp;

import javax.swing.*;
import java.awt.*;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public class BurpExtender implements IBurpExtender, IContextMenuFactory {
    private IBurpExtenderCallbacks callbacks;
    private IExtensionHelpers helpers;

    private CyberStrikeAITab tab;
    private final CyberStrikeAIClient client = new CyberStrikeAIClient();
    private String lastInstruction = HttpMessageFormatter.defaultInstruction();

    @Override
    public void registerExtenderCallbacks(IBurpExtenderCallbacks callbacks) {
        this.callbacks = callbacks;
        this.helpers = callbacks.getHelpers();

        callbacks.setExtensionName("PanghuSec Extension");

        this.tab = new CyberStrikeAITab();
        callbacks.addSuiteTab(tab);

        callbacks.registerContextMenuFactory(this);

        callbacks.printOutput("PanghuSec extension loaded.");
    }

    @Override
    public List<JMenuItem> createMenuItems(IContextMenuInvocation invocation) {
        List<JMenuItem> items = new ArrayList<>();

        JMenuItem sendItem = new JMenuItem("Send to PanghuSec (stream test)");
        sendItem.addActionListener(e -> {
            IHttpRequestResponse[] selected = invocation.getSelectedMessages();
            if (selected == null || selected.length == 0) {
                return;
            }
            sendMessage(selected[0]);
        });

        JMenuItem saveEvidenceItem = new JMenuItem("Save to PanghuSec Evidence Ledger");
        saveEvidenceItem.addActionListener(e -> {
            IHttpRequestResponse[] selected = invocation.getSelectedMessages();
            if (selected == null || selected.length == 0) {
                return;
            }
            saveEvidence(selected[0]);
        });

        items.add(sendItem);
        items.add(saveEvidenceItem);
        return items;
    }

    private void sendMessage(IHttpRequestResponse msg) {
        if (msg == null) return;
        CyberStrikeAIClient.Config cfg = tab.currentConfig();
        String token = tab.getToken();
        if (token == null || token.trim().isEmpty()) {
            JOptionPane.showMessageDialog(tab.getUiComponent(),
                    "Please click Validate first to obtain a token.",
                    "PanghuSec", JOptionPane.WARNING_MESSAGE);
            return;
        }

        SendOptionsDialog.Result options = SendOptionsDialog.show(
                tab.getUiComponent(), client, cfg, token, lastInstruction);
        if (options == null) {
            return;
        }
        lastInstruction = options.instruction;

        String prompt = HttpMessageFormatter.toPrompt(helpers, msg, options.instruction);
        String title = HttpMessageFormatter.getRequestTitle(helpers, msg);
        String agentModeStr = options.agentMode.displayName;
        String roleLabel = options.role.isEmpty() ? "默认" : options.role;
        String runId = tab.startNewRun(title, agentModeStr + " · " + roleLabel, msg);
        tab.appendProgressToRun(runId, "\n[server] " + cfg.baseUrl);
        if (!options.projectId.isEmpty()) {
            tab.appendProgressToRun(runId, "\n[project] " + options.projectId);
        }
        tab.appendProgressToRun(runId, "\n\n");

        client.streamTest(cfg, token, prompt, options.role, options.projectId, options.agentMode,
                new CyberStrikeAIClient.StreamListener() {
            @Override
            public void onEvent(String type, String message, String rawJson) {
                if (type == null) type = "";
                switch (type) {
                    case "response_start":
                        tab.appendProgressToRun(runId, "\n\n[主回复]\n");
                        break;
                    case "response_delta":
                        if (message != null && !message.isEmpty()) {
                            tab.appendFinalToRun(runId, message);
                        }
                        break;
                    case "response":
                        tab.appendFinalToRun(runId, message);
                        tab.setFinalResponse(runId, message);
                        break;
                    case "eino_agent_reply_stream_start":
                    case "agent_reply_stream_start":
                        tab.appendProgressToRun(runId, "\n\n[子代理回复]\n");
                        break;
                    case "eino_agent_reply_stream_delta":
                    case "agent_reply_stream_delta":
                        if (message != null && !message.isEmpty()) {
                            tab.appendProgressToRun(runId, message);
                        }
                        break;
                    case "eino_agent_reply_stream_end":
                    case "agent_reply_stream_end":
                        tab.appendProgressToRun(runId, "\n");
                        break;
                    case "eino_agent_reply":
                    case "agent_reply":
                        if (message != null && !message.isEmpty()) {
                            tab.appendProgressToRun(runId, "\n\n[子代理回复]\n" + message + "\n");
                        }
                        break;
                    case "progress":
                        tab.appendProgressToRun(runId, "\n[progress] " + message + "\n");
                        tab.setRunStatus(runId, "running");
                        break;
                    case "cancelled":
                        tab.appendProgressToRun(runId, "\n[cancelled] " + message + "\n");
                        tab.setRunStatus(runId, "cancelled");
                        break;
                    case "error":
                        tab.appendProgressToRun(runId, "\n[error] " + message + "\n");
                        tab.setRunStatus(runId, "error");
                        break;
                    case "reasoning_chain_stream_start":
                        tab.appendProgressToRun(runId, "\n\n[推理过程]\n");
                        break;
                    case "reasoning_chain_stream_delta":
                        if (message != null && !message.isEmpty()) {
                            tab.appendProgressToRun(runId, message);
                        }
                        break;
                    case "reasoning_chain_stream_end":
                        tab.appendProgressToRun(runId, "\n");
                        break;
                    case "reasoning_chain":
                        if (message != null && !message.isEmpty()) {
                            String streamId = rawJson != null ? SimpleJson.extractStringField(rawJson, "streamId") : "";
                            if (streamId == null || streamId.isEmpty()) {
                                tab.appendProgressToRun(runId, "\n\n[推理过程]\n" + message + "\n");
                            }
                        }
                        break;
                    case "thinking_stream_start":
                        if (tab.isShowDebugEvents()) {
                            tab.resetThinkingStream(runId);
                        }
                        break;
                    case "thinking_stream_delta":
                        if (tab.isShowDebugEvents() && message != null && !message.isEmpty()) {
                            tab.appendProgressToRun(runId, message);
                        }
                        break;
                    case "tool_call":
                    case "tool_result":
                    case "tool_result_delta":
                        if (tab.isShowDebugEvents() && message != null && !message.isEmpty()) {
                            tab.appendProgressToRun(runId, "\n[" + type + "] " + message + "\n");
                        }
                        break;
                    case "conversation":
                        if (rawJson != null) {
                            String convId = SimpleJson.extractStringField(rawJson, "conversationId");
                            if (convId != null && !convId.trim().isEmpty()) {
                                tab.setRunConversationId(runId, convId);
                            }
                        }
                        if (tab.isShowDebugEvents() && message != null && !message.isEmpty()) {
                            tab.appendProgressToRun(runId, "\n[" + type + "] " + message + "\n");
                        }
                        break;
                    case "done":
                        break;
                    default:
                        if (tab.isShowDebugEvents() && message != null && !message.isEmpty()
                                && !type.endsWith("_stream_delta") && !type.endsWith("_stream_start")
                                && !type.endsWith("_stream_end")) {
                            tab.appendProgressToRun(runId, "\n[" + type + "] " + message + "\n");
                        }
                        break;
                }
            }

            @Override
            public void onError(String message, Exception e) {
                boolean cancelled = message != null && message.toLowerCase().contains("cancel");
                tab.appendProgressToRun(runId, cancelled ? "\n[info] " + message + "\n" : "\n[error] " + message + "\n");
                tab.setRunStatus(runId, cancelled ? "cancelled" : "error");
                callbacks.printError("PanghuSec stream error: " + message);
                if (e != null) {
                    callbacks.printError(e.toString());
                }
            }

            @Override
            public void onDone() {
                tab.appendProgressToRun(runId, "\n\n[done]\n");
                tab.setRunStatus(runId, "done");
            }
        });
    }

    private void saveEvidence(IHttpRequestResponse msg) {
        if (msg == null || msg.getRequest() == null) return;
        CyberStrikeAIClient.Config cfg = tab.currentConfig();
        String token = tab.getToken();
        if (token == null || token.trim().isEmpty()) {
            JOptionPane.showMessageDialog(tab.getUiComponent(),
                    "Please click Validate first to obtain a token.",
                    "PanghuSec", JOptionPane.WARNING_MESSAGE);
            return;
        }

        List<CyberStrikeAIClient.ProjectOption> projects;
        try {
            projects = client.fetchProjects(cfg, token);
        } catch (Exception ex) {
            projects = new ArrayList<>();
            projects.add(new CyberStrikeAIClient.ProjectOption("", "(无)"));
        }

        JComboBox<CyberStrikeAIClient.ProjectOption> projectBox = new JComboBox<>(projects.toArray(new CyberStrikeAIClient.ProjectOption[0]));
        JTextField noteField = new JTextField("Imported from Burp Suite", 28);
        JPanel panel = new JPanel(new GridLayout(0, 1, 4, 4));
        panel.add(new JLabel("Target Project:"));
        panel.add(projectBox);
        panel.add(new JLabel("Evidence Note (optional):"));
        panel.add(noteField);

        int res = JOptionPane.showConfirmDialog(
                tab.getUiComponent(),
                panel,
                "Save HTTP Evidence to PanghuSec",
                JOptionPane.OK_CANCEL_OPTION,
                JOptionPane.PLAIN_MESSAGE
        );
        if (res != JOptionPane.OK_OPTION) {
            return;
        }
        CyberStrikeAIClient.ProjectOption selectedProject = (CyberStrikeAIClient.ProjectOption) projectBox.getSelectedItem();
        String projectId = selectedProject != null ? selectedProject.id : "";
        String note = noteField.getText();

        byte[] reqBytes = msg.getRequest();
        IRequestInfo reqInfo = helpers.analyzeRequest(msg);
        String method = reqInfo.getMethod();
        String targetUrl = reqInfo.getUrl() != null ? reqInfo.getUrl().toString() : "";
        Map<String, List<String>> reqHeaders = parseBurpHeaders(reqInfo.getHeaders());
        int reqBodyOffset = reqInfo.getBodyOffset();
        String reqBody = reqBodyOffset < reqBytes.length
                ? new String(Arrays.copyOfRange(reqBytes, reqBodyOffset, reqBytes.length), StandardCharsets.UTF_8)
                : "";

        int status = 0;
        Map<String, List<String>> respHeaders = new LinkedHashMap<>();
        String respBody = "";
        byte[] respBytes = msg.getResponse();
        if (respBytes != null && respBytes.length > 0) {
            IResponseInfo respInfo = helpers.analyzeResponse(respBytes);
            status = respInfo.getStatusCode();
            respHeaders = parseBurpHeaders(respInfo.getHeaders());
            int respBodyOffset = respInfo.getBodyOffset();
            if (respBodyOffset < respBytes.length) {
                respBody = new String(Arrays.copyOfRange(respBytes, respBodyOffset, respBytes.length), StandardCharsets.UTF_8);
            }
        }

        final int finalStatus = status;
        final Map<String, List<String>> finalRespHeaders = respHeaders;
        final String finalRespBody = respBody;
        Thread worker = new Thread(() -> {
            try {
                String evidenceId = client.importEvidence(
                        cfg, token, method, targetUrl, finalStatus,
                        reqHeaders, reqBody, finalRespHeaders, finalRespBody,
                        projectId, note
                );
                callbacks.printOutput("Saved Burp HTTP evidence to PanghuSec: " + evidenceId);
                SwingUtilities.invokeLater(() -> JOptionPane.showMessageDialog(
                        tab.getUiComponent(),
                        "Saved to PanghuSec Evidence Ledger.\nEvidence ID: " + evidenceId,
                        "PanghuSec",
                        JOptionPane.INFORMATION_MESSAGE
                ));
            } catch (Exception ex) {
                callbacks.printError("Failed to import Burp evidence: " + ex.getMessage());
                SwingUtilities.invokeLater(() -> JOptionPane.showMessageDialog(
                        tab.getUiComponent(),
                        "Failed to save evidence: " + ex.getMessage(),
                        "PanghuSec",
                        JOptionPane.ERROR_MESSAGE
                ));
            }
        }, "PanghuSec-ImportEvidence");
        worker.start();
    }

    private static Map<String, List<String>> parseBurpHeaders(List<String> headerLines) {
        Map<String, List<String>> out = new LinkedHashMap<>();
        if (headerLines == null) return out;
        // Skip index 0 (request/status line)
        for (int i = 1; i < headerLines.size(); i++) {
            String line = headerLines.get(i);
            if (line == null) continue;
            int idx = line.indexOf(':');
            if (idx <= 0) continue;
            String key = line.substring(0, idx).trim();
            String val = line.substring(idx + 1).trim();
            if (key.isEmpty()) continue;
            out.computeIfAbsent(key, k -> new ArrayList<>()).add(val);
        }
        return out;
    }
}

