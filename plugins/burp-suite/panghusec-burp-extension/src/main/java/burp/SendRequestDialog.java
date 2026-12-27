package burp;

import java.awt.BorderLayout;
import java.awt.Component;
import java.awt.Font;
import java.awt.GridBagConstraints;
import java.awt.GridBagLayout;
import java.awt.Insets;
import java.util.List;
import javax.swing.BorderFactory;
import javax.swing.JComboBox;
import javax.swing.JLabel;
import javax.swing.JOptionPane;
import javax.swing.JPanel;
import javax.swing.JScrollPane;
import javax.swing.JTextArea;
import javax.swing.SwingUtilities;

/**
 * 右键“Send to PanghuSec”时弹出的发送选项：项目、角色、对话模式与测试指令。
 *
 * <p>项目/角色列表打开对话框后异步拉取（不阻塞界面），拉取失败时下拉框
 * 退化为默认项并弹窗说明，用户仍可按默认发送。上次的选择（项目、角色、
 * 模式）在本次 Burp 会话内记住，连续测同类流量不用反复选。
 */
final class SendRequestDialog {

    private SendRequestDialog() {
    }

    /** 用户确认后的发送选项。 */
    static final class Choices {
        final String instruction;
        final String projectId;
        final String role;
        final PanghuSecApiClient.AgentMode mode;

        Choices(String instruction, String projectId, String role, PanghuSecApiClient.AgentMode mode) {
            this.instruction = instruction;
            this.projectId = projectId == null ? "" : projectId;
            this.role = role == null ? "" : role;
            this.mode = mode;
        }
    }

    private static String rememberedProjectId = "";
    private static String rememberedRole = "";
    private static PanghuSecApiClient.AgentMode rememberedMode;

    /**
     * 弹出对话框；用户取消返回 null。
     *
     * @param defaultInstruction 指令编辑框的初始文本（上次用过的指令）
     */
    static Choices ask(Component parent, PanghuSecApiClient client,
                       PanghuSecApiClient.Endpoint endpoint, String token,
                       String defaultInstruction) {
        PanghuSecApiClient.AgentMode initialMode = rememberedMode != null
                ? rememberedMode
                : PanghuSecApiClient.AgentMode.SINGLE;

        JComboBox<PanghuSecApiClient.ProjectChoice> projectBox = new JComboBox<>();
        projectBox.addItem(new PanghuSecApiClient.ProjectChoice("", "加载中..."));
        projectBox.setEnabled(false);

        JComboBox<PanghuSecApiClient.RoleChoice> roleBox = new JComboBox<>();
        roleBox.addItem(new PanghuSecApiClient.RoleChoice("", "加载中..."));
        roleBox.setEnabled(false);

        JComboBox<PanghuSecApiClient.AgentMode> modeBox =
                new JComboBox<>(PanghuSecApiClient.AgentMode.values());
        modeBox.setSelectedItem(initialMode);

        JPanel selectors = new JPanel(new GridBagLayout());
        GridBagConstraints cell = new GridBagConstraints();
        cell.insets = new Insets(4, 6, 4, 6);
        cell.fill = GridBagConstraints.HORIZONTAL;
        cell.weightx = 1.0;

        cell.gridy = 0;
        cell.gridx = 0;
        selectors.add(new JLabel("项目"), cell);
        cell.gridx = 1;
        selectors.add(new JLabel("角色"), cell);
        cell.gridx = 2;
        selectors.add(new JLabel("对话模式"), cell);

        cell.gridy = 1;
        cell.gridx = 0;
        selectors.add(projectBox, cell);
        cell.gridx = 1;
        selectors.add(roleBox, cell);
        cell.gridx = 2;
        selectors.add(modeBox, cell);

        JTextArea instructionEditor = new JTextArea(
                defaultInstruction == null || defaultInstruction.trim().isEmpty()
                        ? CapturedMessageText.DEFAULT_INSTRUCTION
                        : defaultInstruction,
                7, 70);
        instructionEditor.setLineWrap(true);
        instructionEditor.setWrapStyleWord(true);
        instructionEditor.setFont(new Font(Font.SANS_SERIF, Font.PLAIN, 13));

        JPanel instructionPanel = new JPanel(new BorderLayout(0, 6));
        instructionPanel.add(new JLabel("测试指令（可针对当前流量修改）："), BorderLayout.NORTH);
        instructionPanel.add(new JScrollPane(instructionEditor), BorderLayout.CENTER);

        JPanel panel = new JPanel(new BorderLayout(0, 10));
        panel.setBorder(BorderFactory.createEmptyBorder(4, 4, 0, 4));
        panel.add(selectors, BorderLayout.NORTH);
        panel.add(instructionPanel, BorderLayout.CENTER);

        loadCatalogs(parent, client, endpoint, token, projectBox, roleBox);

        int answer = JOptionPane.showConfirmDialog(parent, panel, "发送到 PanghuSec",
                JOptionPane.OK_CANCEL_OPTION, JOptionPane.PLAIN_MESSAGE);
        if (answer != JOptionPane.OK_OPTION) {
            return null;
        }

        PanghuSecApiClient.ProjectChoice project =
                (PanghuSecApiClient.ProjectChoice) projectBox.getSelectedItem();
        PanghuSecApiClient.RoleChoice role =
                (PanghuSecApiClient.RoleChoice) roleBox.getSelectedItem();
        PanghuSecApiClient.AgentMode mode =
                (PanghuSecApiClient.AgentMode) modeBox.getSelectedItem();
        if (mode == null) {
            mode = initialMode;
        }

        String instruction = instructionEditor.getText().trim();
        if (instruction.isEmpty()) {
            instruction = CapturedMessageText.DEFAULT_INSTRUCTION;
        }

        rememberedProjectId = project != null ? project.id : "";
        rememberedRole = role != null ? role.name : "";
        rememberedMode = mode;
        return new Choices(instruction, rememberedProjectId, rememberedRole, mode);
    }

    /** 后台拉取项目/角色并回填下拉框，恢复上次选择。 */
    private static void loadCatalogs(Component parent, PanghuSecApiClient client,
                                     PanghuSecApiClient.Endpoint endpoint, String token,
                                     JComboBox<PanghuSecApiClient.ProjectChoice> projectBox,
                                     JComboBox<PanghuSecApiClient.RoleChoice> roleBox) {
        Thread loader = new Thread(() -> {
            try {
                List<PanghuSecApiClient.ProjectChoice> projects = client.fetchProjects(endpoint, token);
                List<PanghuSecApiClient.RoleChoice> roles = client.fetchRoles(endpoint, token);
                SwingUtilities.invokeLater(() -> {
                    projectBox.removeAllItems();
                    for (PanghuSecApiClient.ProjectChoice choice : projects) {
                        projectBox.addItem(choice);
                        if (choice.id.equals(rememberedProjectId)) {
                            projectBox.setSelectedItem(choice);
                        }
                    }
                    projectBox.setEnabled(true);

                    roleBox.removeAllItems();
                    for (PanghuSecApiClient.RoleChoice choice : roles) {
                        roleBox.addItem(choice);
                        if (choice.name.equals(rememberedRole)) {
                            roleBox.setSelectedItem(choice);
                        }
                    }
                    roleBox.setEnabled(true);
                });
            } catch (Exception ex) {
                SwingUtilities.invokeLater(() -> {
                    projectBox.removeAllItems();
                    projectBox.addItem(new PanghuSecApiClient.ProjectChoice("", "(加载失败)"));
                    projectBox.setEnabled(true);
                    roleBox.removeAllItems();
                    roleBox.addItem(new PanghuSecApiClient.RoleChoice("", "默认"));
                    roleBox.setEnabled(true);
                    JOptionPane.showMessageDialog(parent,
                            "加载项目/角色失败: " + ex.getMessage(),
                            "PanghuSec", JOptionPane.WARNING_MESSAGE);
                });
            }
        }, "PanghuSec-LoadCatalog");
        loader.setDaemon(true);
        loader.start();
    }
}
