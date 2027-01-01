<!-- 由 scripts/gen-module-graph.ts 生成——请勿手工编辑。
     运行 `pnpm run gen-module-graph` 重新生成。 -->

# 共享实例依赖关系图

[English](module-graph.md) | 中文

`@aeven/*` harness 包之间的 peer 依赖关系。peer 表示消费端需要提供共享实例，不包括普通运行时 dependency 或仅开发期关系。该图按 `packages/<group>/<pkg>` 层级分组；边 `a --> b` 表示包 `a` peer 依赖包 `b`。名称中的 `@aeven/` 前缀已移除。

```mermaid
flowchart TD
  subgraph group_util["packages/util"]
    pkg_atomic_write["atomic-write"]
    pkg_brand["brand"]
    pkg_brand_page["brand-page"]
    pkg_concurrency["concurrency"]
    pkg_deque["deque"]
    pkg_git_executable["git-executable"]
    pkg_home_paths["home-paths"]
    pkg_http_proxy["http-proxy"]
    pkg_launch_environment["launch-environment"]
    pkg_native_command["native-command"]
    pkg_npm_tarball["npm-tarball"]
    pkg_output_retention["output-retention"]
    pkg_timeout["timeout"]
    pkg_util_crypto["util-crypto"]
    pkg_util_time["util-time"]
    pkg_util_values["util-values"]
    pkg_util_workspace_path["util-workspace-path"]
  end
  subgraph group_llm["packages/llm"]
    pkg_deepseek_llm_api_extensions["deepseek-llm-api-extensions"]
    pkg_llm["llm"]
    pkg_llm_aeven["llm-aeven"]
    pkg_llm_antigravity["llm-antigravity"]
    pkg_llm_cache_warm["llm-cache-warm"]
    pkg_llm_claude_code["llm-claude-code"]
    pkg_llm_deepseek["llm-deepseek"]
    pkg_llm_pi_ai["llm-pi-ai"]
    pkg_llm_retry["llm-retry"]
    pkg_plugin_package_inventory_deepseek["plugin-package-inventory-deepseek"]
    pkg_subscription_auth["subscription-auth"]
    pkg_token_meter["token-meter"]
  end
  subgraph group_core["packages/core"]
    pkg_agent["agent"]
    pkg_agent_default_model["agent-default-model"]
    pkg_agent_loop["agent-loop"]
    pkg_agent_tool_presentation["agent-tool-presentation"]
    pkg_automations["automations"]
    pkg_scope["scope"]
    pkg_session["session"]
    pkg_system_prompt["system-prompt"]
    pkg_tool_search["tool-search"]
    pkg_tools["tools"]
  end
  subgraph group_goal["packages/goal"]
    pkg_command_goal["command-goal"]
    pkg_goal["goal"]
    pkg_goal_round_driver["goal-round-driver"]
    pkg_tool_goal["tool-goal"]
  end
  subgraph group_fs["packages/fs"]
    pkg_fs["fs"]
    pkg_fs_local["fs-local"]
    pkg_fs_observation_policy["fs-observation-policy"]
    pkg_fs_sandbox["fs-sandbox"]
    pkg_tool_fs["tool-fs"]
    pkg_tool_fs_search["tool-fs-search"]
    pkg_tool_str_replace_editor["tool-str-replace-editor"]
  end
  subgraph group_skill["packages/skill"]
    pkg_skill["skill"]
    pkg_skill_badge["skill-badge"]
    pkg_skill_catalog["skill-catalog"]
    pkg_skill_filesystem["skill-filesystem"]
    pkg_tool_skill["tool-skill"]
  end
  subgraph group_subagent["packages/subagent"]
    pkg_subagent["subagent"]
    pkg_subagent_acp["subagent-acp"]
    pkg_subagent_avn_sdk["subagent-avn-sdk"]
    pkg_subagent_claude_code["subagent-claude-code"]
    pkg_subagent_codex["subagent-codex"]
    pkg_subagent_fork_in_process["subagent-fork-in-process"]
    pkg_subagent_in_process_driver["subagent-in-process-driver"]
    pkg_subagent_spawn_in_process["subagent-spawn-in-process"]
    pkg_tool_subagent["tool-subagent"]
    pkg_tool_subagent_control["tool-subagent-control"]
  end
  subgraph group_web["packages/web"]
    pkg_browser_chromium["browser-chromium"]
    pkg_browser_engine["browser-engine"]
    pkg_tool_browser["tool-browser"]
    pkg_tool_image_search["tool-image-search"]
    pkg_tool_web["tool-web"]
    pkg_web["web"]
    pkg_web_fetch_http["web-fetch-http"]
    pkg_web_search_deepseek["web-search-deepseek"]
    pkg_web_search_exa["web-search-exa"]
    pkg_web_search_perplexity["web-search-perplexity"]
  end
  subgraph group_spill["packages/spill"]
    pkg_spill["spill"]
    pkg_spill_local["spill-local"]
    pkg_spill_policy["spill-policy"]
  end
  subgraph group_todo["packages/todo"]
    pkg_tool_todo["tool-todo"]
  end
  subgraph group_plan["packages/plan"]
    pkg_plan_mode["plan-mode"]
  end
  subgraph group_hooks["packages/hooks"]
    pkg_hook_protocol["hook-protocol"]
    pkg_hooks_claude_code["hooks-claude-code"]
    pkg_hooks_codex["hooks-codex"]
  end
  subgraph group_session_query["packages/session-query"]
    pkg_session_query["session-query"]
    pkg_session_query_sqlite["session-query-sqlite"]
    pkg_tool_session_query["tool-session-query"]
  end
  subgraph group_acp["packages/acp"]
    pkg_acp["acp"]
  end
  subgraph group_api["packages/api"]
    pkg_api_gateway["api-gateway"]
    pkg_api_job_controller["api-job-controller"]
    pkg_api_remotes["api-remotes"]
    pkg_api_session_controller["api-session-controller"]
    pkg_api_settings_controller["api-settings-controller"]
    pkg_api_sync_controller["api-sync-controller"]
    pkg_api_terminal_controller["api-terminal-controller"]
    pkg_api_workspace_controller["api-workspace-controller"]
    pkg_api_workspace_files["api-workspace-files"]
  end
  subgraph group_attachment["packages/attachment"]
    pkg_attachment["attachment"]
    pkg_attachment_local["attachment-local"]
  end
  subgraph group_boot["packages/boot"]
    pkg_app_boot["app-boot"]
    pkg_cmdline["cmdline"]
  end
  subgraph group_bundle["packages/bundle"]
    pkg_acp_app["acp-app"]
    pkg_base["base"]
    pkg_headless["headless"]
    pkg_hosted_app["hosted-app"]
    pkg_sdk_app["sdk-app"]
    pkg_sdk_minimal["sdk-minimal"]
    pkg_web_app["web-app"]
  end
  subgraph group_capability["packages/capability"]
    pkg_capability["capability"]
    pkg_tool_capability["tool-capability"]
  end
  subgraph group_client["packages/client"]
    pkg_client_connection["client-connection"]
    pkg_client_hmr["client-hmr"]
    pkg_client_hypermarkdown["client-hypermarkdown"]
    pkg_client_locale["client-locale"]
    pkg_client_modules["client-modules"]
    pkg_client_store["client-store"]
    pkg_client_ui_account_aeven["client-ui-account-aeven"]
    pkg_client_ui_approval["client-ui-approval"]
    pkg_client_ui_artifacts["client-ui-artifacts"]
    pkg_client_ui_attachment["client-ui-attachment"]
    pkg_client_ui_auth_aeven["client-ui-auth-aeven"]
    pkg_client_ui_automations["client-ui-automations"]
    pkg_client_ui_brand_official["client-ui-brand-official"]
    pkg_client_ui_chat["client-ui-chat"]
    pkg_client_ui_commands["client-ui-commands"]
    pkg_client_ui_conversation["client-ui-conversation"]
    pkg_client_ui_deliverables["client-ui-deliverables"]
    pkg_client_ui_desktop_handoff["client-ui-desktop-handoff"]
    pkg_client_ui_directory_picker_browse["client-ui-directory-picker-browse"]
    pkg_client_ui_directory_picker_native["client-ui-directory-picker-native"]
    pkg_client_ui_goal["client-ui-goal"]
    pkg_client_ui_imagine["client-ui-imagine"]
    pkg_client_ui_input_trigger["client-ui-input-trigger"]
    pkg_client_ui_jobs["client-ui-jobs"]
    pkg_client_ui_layout["client-ui-layout"]
    pkg_client_ui_location["client-ui-location"]
    pkg_client_ui_message_feedback["client-ui-message-feedback"]
    pkg_client_ui_message_share["client-ui-message-share"]
    pkg_client_ui_model_selection["client-ui-model-selection"]
    pkg_client_ui_permission_presets["client-ui-permission-presets"]
    pkg_client_ui_plan["client-ui-plan"]
    pkg_client_ui_primitives["client-ui-primitives"]
    pkg_client_ui_push["client-ui-push"]
    pkg_client_ui_reference["client-ui-reference"]
    pkg_client_ui_renderer["client-ui-renderer"]
    pkg_client_ui_safety["client-ui-safety"]
    pkg_client_ui_session["client-ui-session"]
    pkg_client_ui_settings["client-ui-settings"]
    pkg_client_ui_settings_general["client-ui-settings-general"]
    pkg_client_ui_settings_integrations["client-ui-settings-integrations"]
    pkg_client_ui_settings_memory["client-ui-settings-memory"]
    pkg_client_ui_settings_models["client-ui-settings-models"]
    pkg_client_ui_settings_personalization["client-ui-settings-personalization"]
    pkg_client_ui_settings_plugin_inventory["client-ui-settings-plugin-inventory"]
    pkg_client_ui_settings_plugins["client-ui-settings-plugins"]
    pkg_client_ui_settings_sync["client-ui-settings-sync"]
    pkg_client_ui_sidebar["client-ui-sidebar"]
    pkg_client_ui_sidebar_browser["client-ui-sidebar-browser"]
    pkg_client_ui_sidebar_device["client-ui-sidebar-device"]
    pkg_client_ui_sidebar_files["client-ui-sidebar-files"]
    pkg_client_ui_sidebar_meeting["client-ui-sidebar-meeting"]
    pkg_client_ui_sidebar_right["client-ui-sidebar-right"]
    pkg_client_ui_sidebar_select["client-ui-sidebar-select"]
    pkg_client_ui_sidebar_terminal["client-ui-sidebar-terminal"]
    pkg_client_ui_skill["client-ui-skill"]
    pkg_client_ui_slots["client-ui-slots"]
    pkg_client_ui_subagent["client-ui-subagent"]
    pkg_client_ui_theme["client-ui-theme"]
    pkg_client_ui_tool["client-ui-tool"]
    pkg_client_ui_trajectory["client-ui-trajectory"]
    pkg_client_ui_tts["client-ui-tts"]
    pkg_client_ui_update["client-ui-update"]
    pkg_client_ui_user_questions["client-ui-user-questions"]
    pkg_client_ui_voice_input["client-ui-voice-input"]
    pkg_client_ui_workflow_run["client-ui-workflow-run"]
    pkg_client_ui_workspace["client-ui-workspace"]
    pkg_client_ui_workspace_name["client-ui-workspace-name"]
    pkg_client_web["client-web"]
  end
  subgraph group_code_runtime["packages/code-runtime"]
    pkg_code_runtime["code-runtime"]
    pkg_code_runtime_worker_thread["code-runtime-worker-thread"]
  end
  subgraph group_compaction["packages/compaction"]
    pkg_command_compact["command-compact"]
    pkg_compaction["compaction"]
    pkg_compaction_basic["compaction-basic"]
    pkg_compaction_tool_result_pruner["compaction-tool-result-pruner"]
  end
  subgraph group_computer_use["packages/computer-use"]
    pkg_computer_use["computer-use"]
    pkg_computer_use_benchmark["computer-use-benchmark"]
    pkg_computer_use_cua_driver_mcp["computer-use-cua-driver-mcp"]
    pkg_computer_use_desktop["computer-use-desktop"]
    pkg_computer_use_executor["computer-use-executor"]
    pkg_computer_use_formats["computer-use-formats"]
    pkg_computer_use_layout["computer-use-layout"]
    pkg_computer_use_macos["computer-use-macos"]
    pkg_computer_use_macos_apple_events["computer-use-macos-apple-events"]
    pkg_computer_use_macos_provider["computer-use-macos-provider"]
    pkg_computer_use_router["computer-use-router"]
    pkg_computer_use_session["computer-use-session"]
    pkg_computer_use_tasks["computer-use-tasks"]
    pkg_computer_use_windows["computer-use-windows"]
    pkg_computer_use_windows_com["computer-use-windows-com"]
    pkg_computer_use_windows_provider["computer-use-windows-provider"]
  end
  subgraph group_context["packages/context"]
    pkg_agent_instructions["agent-instructions"]
    pkg_file_reference["file-reference"]
    pkg_file_reference_local["file-reference-local"]
    pkg_project_context["project-context"]
    pkg_reply_language["reply-language"]
    pkg_session_reference["session-reference"]
    pkg_time_context["time-context"]
    pkg_tmux_context["tmux-context"]
  end
  subgraph group_credentials["packages/credentials"]
    pkg_authorization["authorization"]
    pkg_credentials["credentials"]
    pkg_credentials_local["credentials-local"]
  end
  subgraph group_device["packages/device"]
    pkg_device["device"]
    pkg_device_local["device-local"]
    pkg_tool_device["tool-device"]
  end
  subgraph group_document["packages/document"]
    pkg_document_extract["document-extract"]
    pkg_document_extract_js["document-extract-js"]
    pkg_document_extract_ocr["document-extract-ocr"]
    pkg_document_extract_office["document-extract-office"]
    pkg_document_extract_video["document-extract-video"]
  end
  subgraph group_e2b["packages/e2b"]
    pkg_e2b["e2b"]
    pkg_fs_e2b["fs-e2b"]
    pkg_subprocess_e2b["subprocess-e2b"]
  end
  subgraph group_experimental["packages/experimental"]
    pkg_experimental_browser_overlay["experimental-browser-overlay"]
    pkg_experimental_code_runtime_python["experimental-code-runtime-python"]
    pkg_experimental_inspector["experimental-inspector"]
    pkg_experimental_webworker_packer["experimental-webworker-packer"]
    pkg_experimental_webworker_runtime["experimental-webworker-runtime"]
  end
  subgraph group_extensions["packages/extensions"]
    pkg_client_ui_cordis["client-ui-cordis"]
    pkg_cordis_client_runner["cordis-client-runner"]
    pkg_cordis_host_runner["cordis-host-runner"]
    pkg_tool_cordis["tool-cordis"]
  end
  subgraph group_feedback["packages/feedback"]
    pkg_command_feedback["command-feedback"]
    pkg_message_feedback["message-feedback"]
  end
  subgraph group_guard["packages/guard"]
    pkg_bash_edit_guard["bash-edit-guard"]
    pkg_repeat_tool_reminder["repeat-tool-reminder"]
    pkg_tool_call_access_policy["tool-call-access-policy"]
    pkg_tool_call_timeout_policy["tool-call-timeout-policy"]
    pkg_turn_review["turn-review"]
  end
  subgraph group_host["packages/host"]
    pkg_cloud_meter["cloud-meter"]
    pkg_host_account_data["host-account-data"]
    pkg_host_account_integrations["host-account-integrations"]
    pkg_host_app_preview["host-app-preview"]
    pkg_host_artifact_previews["host-artifact-previews"]
    pkg_host_artifacts["host-artifacts"]
    pkg_host_directory_picker["host-directory-picker"]
    pkg_host_directory_picker_auto["host-directory-picker-auto"]
    pkg_host_directory_picker_browse["host-directory-picker-browse"]
    pkg_host_directory_picker_native["host-directory-picker-native"]
    pkg_host_frontend_static["host-frontend-static"]
    pkg_host_message_share["host-message-share"]
    pkg_host_plugin_inventory["host-plugin-inventory"]
    pkg_host_project_offer["host-project-offer"]
    pkg_host_webserver["host-webserver"]
    pkg_host_workspace_files["host-workspace-files"]
    pkg_push_notify["push-notify"]
  end
  subgraph group_identity["packages/identity"]
    pkg_identity_user["identity-user"]
    pkg_identity_user_aeven["identity-user-aeven"]
  end
  subgraph group_interaction["packages/interaction"]
    pkg_commands["commands"]
    pkg_permission_presets["permission-presets"]
    pkg_tool_ask_user["tool-ask-user"]
    pkg_tool_desktop_handoff["tool-desktop-handoff"]
    pkg_tool_location["tool-location"]
    pkg_user_approval["user-approval"]
    pkg_user_questions["user-questions"]
  end
  subgraph group_jobs["packages/jobs"]
    pkg_jobs["jobs"]
    pkg_jobs_local["jobs-local"]
    pkg_tool_jobs["tool-jobs"]
  end
  subgraph group_lsp["packages/lsp"]
    pkg_lsp["lsp"]
    pkg_lsp_stdio["lsp-stdio"]
    pkg_tool_lsp["tool-lsp"]
  end
  subgraph group_mail["packages/mail"]
    pkg_mail["mail"]
    pkg_tool_mail["tool-mail"]
  end
  subgraph group_mcp["packages/mcp"]
    pkg_mcp_client["mcp-client"]
  end
  subgraph group_media["packages/media"]
    pkg_media["media"]
    pkg_media_aeven["media-aeven"]
    pkg_media_deepinfra["media-deepinfra"]
    pkg_media_openrouter["media-openrouter"]
    pkg_media_pi_ai["media-pi-ai"]
    pkg_tool_media["tool-media"]
  end
  subgraph group_memory["packages/memory"]
    pkg_api_memory_manager["api-memory-manager"]
    pkg_memory["memory"]
    pkg_memory_context["memory-context"]
    pkg_memory_invariants["memory-invariants"]
    pkg_memory_memos["memory-memos"]
    pkg_tool_memory["tool-memory"]
  end
  subgraph group_motion["packages/motion"]
    pkg_api_motion["api-motion"]
    pkg_motion["motion"]
    pkg_motion_hyperframes["motion-hyperframes"]
    pkg_motion_sandbox["motion-sandbox"]
    pkg_tool_motion["tool-motion"]
  end
  subgraph group_preset["packages/preset"]
    pkg_agent_presets["agent-presets"]
    pkg_persona["persona"]
    pkg_personalization["personalization"]
  end
  subgraph group_runtime_diagnostics["packages/runtime-diagnostics"]
    pkg_invariants["invariants"]
  end
  subgraph group_sandbox["packages/sandbox"]
    pkg_sandbox["sandbox"]
    pkg_sandbox_jail["sandbox-jail"]
    pkg_sandbox_local["sandbox-local"]
    pkg_sandbox_policy["sandbox-policy"]
    pkg_sandbox_windows_acl["sandbox-windows-acl"]
    pkg_tool_elevation["tool-elevation"]
  end
  subgraph group_schedule["packages/schedule"]
    pkg_schedule["schedule"]
  end
  subgraph group_sdk["packages/sdk"]
    pkg_sdk_client["sdk-client"]
    pkg_sdk_jsonrpc_server["sdk-jsonrpc-server"]
    pkg_sdk_protocol["sdk-protocol"]
  end
  subgraph group_session["packages/session"]
    pkg_session_checkpoint_policy["session-checkpoint-policy"]
    pkg_session_handoff["session-handoff"]
    pkg_session_log_deepseek["session-log-deepseek"]
    pkg_session_next_prompt["session-next-prompt"]
    pkg_session_persistence["session-persistence"]
    pkg_session_persistence_jsonl["session-persistence-jsonl"]
    pkg_session_projection["session-projection"]
    pkg_session_projection_cache["session-projection-cache"]
    pkg_session_stats["session-stats"]
    pkg_session_sync["session-sync"]
    pkg_session_title["session-title"]
    pkg_session_title_all_prompts_llm["session-title-all-prompts-llm"]
    pkg_session_title_first_prompt_llm["session-title-first-prompt-llm"]
    pkg_session_title_llm["session-title-llm"]
    pkg_session_turn_outline["session-turn-outline"]
    pkg_tool_working_directory["tool-working-directory"]
    pkg_tool_worktrees["tool-worktrees"]
    pkg_working_directory["working-directory"]
    pkg_worktrees["worktrees"]
  end
  subgraph group_settings["packages/settings"]
    pkg_settings["settings"]
    pkg_settings_file["settings-file"]
    pkg_settings_sync["settings-sync"]
  end
  subgraph group_shell["packages/shell"]
    pkg_bash_local["bash-local"]
    pkg_bash_sandbox["bash-sandbox"]
    pkg_pwsh_local["pwsh-local"]
    pkg_pwsh_sandbox["pwsh-sandbox"]
    pkg_shell["shell"]
    pkg_shell_env["shell-env"]
    pkg_tool_bash["tool-bash"]
    pkg_tool_bash_persistent["tool-bash-persistent"]
    pkg_tool_pwsh["tool-pwsh"]
    pkg_tool_pwsh_persistent["tool-pwsh-persistent"]
  end
  subgraph group_speech["packages/speech"]
    pkg_api_speech_to_text["api-speech-to-text"]
    pkg_api_text_to_speech["api-text-to-speech"]
    pkg_recordings["recordings"]
    pkg_speaker_diarization["speaker-diarization"]
    pkg_speaker_diarization_web["speaker-diarization-web"]
    pkg_speech_to_text["speech-to-text"]
    pkg_speech_to_text_aeven["speech-to-text-aeven"]
    pkg_speech_to_text_whisper["speech-to-text-whisper"]
    pkg_text_to_speech["text-to-speech"]
    pkg_text_to_speech_edge["text-to-speech-edge"]
    pkg_tool_read_aloud["tool-read-aloud"]
    pkg_tool_recordings["tool-recordings"]
  end
  subgraph group_storage["packages/storage"]
    pkg_storage["storage"]
    pkg_storage_domain["storage-domain"]
    pkg_storage_json["storage-json"]
    pkg_storage_sqlite["storage-sqlite"]
  end
  subgraph group_subprocess["packages/subprocess"]
    pkg_subprocess["subprocess"]
    pkg_subprocess_executor["subprocess-executor"]
    pkg_subprocess_local["subprocess-local"]
    pkg_win32_process["win32-process"]
  end
  subgraph group_sync["packages/sync"]
    pkg_aeven_folder_sync["aeven-folder-sync"]
    pkg_file_sync["file-sync"]
    pkg_file_sync_syncthing["file-sync-syncthing"]
    pkg_mac_export["mac-export"]
    pkg_sync["sync"]
    pkg_sync_vault["sync-vault"]
    pkg_sync_yjs["sync-yjs"]
  end
  subgraph group_team["packages/team"]
    pkg_agent_team["agent-team"]
    pkg_tool_agent_team["tool-agent-team"]
  end
  subgraph group_terminal["packages/terminal"]
    pkg_terminal["terminal"]
    pkg_terminal_bash["terminal-bash"]
    pkg_tool_terminal["tool-terminal"]
  end
  subgraph group_test_support["packages/test-support"]
    pkg_agent_loop_testkit["agent-loop-testkit"]
    pkg_client_test_runtime["client-test-runtime"]
    pkg_llm_mock_server["llm-mock-server"]
    pkg_llm_replay["llm-replay"]
    pkg_loader_smoke["loader-smoke"]
    pkg_session_snapshot["session-snapshot"]
  end
  subgraph group_typert["packages/typert"]
    pkg_typert_generator["typert-generator"]
    pkg_typert_loader["typert-loader"]
    pkg_typert_protocol["typert-protocol"]
    pkg_typert_registry["typert-registry"]
  end
  subgraph group_vcs["packages/vcs"]
    pkg_tool_vcs["tool-vcs"]
    pkg_vcs["vcs"]
    pkg_vcs_git["vcs-git"]
  end
  subgraph group_webhook["packages/webhook"]
    pkg_webhook["webhook"]
    pkg_webhook_github["webhook-github"]
  end
  subgraph group_workflow["packages/workflow"]
    pkg_tool_ralph["tool-ralph"]
    pkg_tool_workflow["tool-workflow"]
    pkg_workflow["workflow"]
    pkg_workflow_worker_thread["workflow-worker-thread"]
  end
  subgraph group_workspace["packages/workspace"]
    pkg_workspace["workspace"]
    pkg_workspace_file_sync["workspace-file-sync"]
    pkg_workspace_git_sync["workspace-git-sync"]
  end
  pkg_subscription_auth --> pkg_llm
  pkg_scope --> pkg_invariants
  pkg_web --> pkg_llm
  pkg_attachment --> pkg_brand
  pkg_capability --> pkg_sync
  pkg_computer_use --> pkg_brand
  pkg_computer_use_desktop --> pkg_brand
  pkg_credentials --> pkg_invariants
  pkg_document_extract_js --> pkg_document_extract
  pkg_document_extract_ocr --> pkg_document_extract
  pkg_document_extract_office --> pkg_document_extract
  pkg_e2b --> pkg_http_proxy
  pkg_experimental_code_runtime_python --> pkg_code_runtime
  pkg_experimental_code_runtime_python --> pkg_timeout
  pkg_experimental_code_runtime_python --> pkg_util_values
  pkg_experimental_inspector --> pkg_client_modules
  pkg_experimental_inspector --> pkg_host_webserver
  pkg_experimental_webworker_runtime --> pkg_client_connection
  pkg_experimental_webworker_runtime --> pkg_client_modules
  pkg_experimental_webworker_runtime --> pkg_host_webserver
  pkg_host_directory_picker_auto --> pkg_client_ui_directory_picker_browse
  pkg_host_directory_picker_auto --> pkg_client_ui_directory_picker_native
  pkg_host_directory_picker_auto --> pkg_host_directory_picker_browse
  pkg_host_directory_picker_auto --> pkg_host_directory_picker_native
  pkg_host_directory_picker_auto --> pkg_host_webserver
  pkg_host_frontend_static --> pkg_client_connection
  pkg_host_frontend_static --> pkg_host_webserver
  pkg_lsp --> pkg_brand
  pkg_lsp --> pkg_llm
  pkg_api_text_to_speech --> pkg_text_to_speech
  pkg_api_text_to_speech --> pkg_typert_protocol
  pkg_text_to_speech_edge --> pkg_text_to_speech
  pkg_storage_domain --> pkg_invariants
  pkg_storage_domain --> pkg_storage
  pkg_storage_json --> pkg_storage
  pkg_storage_sqlite --> pkg_storage
  pkg_subprocess --> pkg_http_proxy
  pkg_typert_loader --> pkg_typert_registry
  pkg_vcs --> pkg_brand
  pkg_vcs --> pkg_llm
  pkg_session --> pkg_scope
  pkg_system_prompt --> pkg_invariants
  pkg_system_prompt --> pkg_llm
  pkg_system_prompt --> pkg_scope
  pkg_skill --> pkg_llm
  pkg_skill --> pkg_scope
  pkg_web_fetch_http --> pkg_http_proxy
  pkg_web_fetch_http --> pkg_timeout
  pkg_web_fetch_http --> pkg_web
  pkg_web_search_exa --> pkg_launch_environment
  pkg_web_search_exa --> pkg_web
  pkg_web_search_perplexity --> pkg_launch_environment
  pkg_web_search_perplexity --> pkg_web
  pkg_api_remotes --> pkg_scope
  pkg_authorization --> pkg_credentials
  pkg_authorization --> pkg_invariants
  pkg_authorization --> pkg_llm
  pkg_credentials_local --> pkg_atomic_write
  pkg_credentials_local --> pkg_credentials
  pkg_credentials_local --> pkg_home_paths
  pkg_credentials_local --> pkg_launch_environment
  pkg_subprocess_e2b --> pkg_e2b
  pkg_subprocess_e2b --> pkg_subprocess
  pkg_subprocess_e2b --> pkg_timeout
  pkg_identity_user --> pkg_credentials
  pkg_subprocess_local --> pkg_subprocess
  pkg_subprocess_local --> pkg_timeout
  pkg_sync_yjs --> pkg_credentials
  pkg_sync_yjs --> pkg_sync
  pkg_vcs_git --> pkg_llm
  pkg_vcs_git --> pkg_subprocess
  pkg_vcs_git --> pkg_vcs
  pkg_skill_badge --> pkg_skill
  pkg_spill --> pkg_brand
  pkg_spill --> pkg_llm
  pkg_spill --> pkg_session
  pkg_api_sync_controller --> pkg_identity_user
  pkg_api_sync_controller --> pkg_sync
  pkg_api_sync_controller --> pkg_sync_vault
  pkg_api_sync_controller --> pkg_typert_protocol
  pkg_app_boot --> pkg_home_paths
  pkg_app_boot --> pkg_launch_environment
  pkg_app_boot --> pkg_system_prompt
  pkg_code_runtime_worker_thread --> pkg_code_runtime
  pkg_code_runtime_worker_thread --> pkg_session
  pkg_code_runtime_worker_thread --> pkg_timeout
  pkg_device --> pkg_identity_user
  pkg_device --> pkg_typert_protocol
  pkg_identity_user_aeven --> pkg_credentials
  pkg_identity_user_aeven --> pkg_host_webserver
  pkg_identity_user_aeven --> pkg_identity_user
  pkg_persona --> pkg_system_prompt
  pkg_sandbox --> pkg_llm
  pkg_sandbox --> pkg_session
  pkg_session_handoff --> pkg_session
  pkg_session_log_deepseek --> pkg_deepseek_llm_api_extensions
  pkg_session_log_deepseek --> pkg_invariants
  pkg_session_log_deepseek --> pkg_session
  pkg_session_persistence --> pkg_brand
  pkg_session_persistence --> pkg_session
  pkg_session_persistence --> pkg_timeout
  pkg_session_projection --> pkg_session
  pkg_settings --> pkg_brand
  pkg_settings --> pkg_invariants
  pkg_settings --> pkg_session
  pkg_subprocess_executor --> pkg_subprocess
  pkg_subprocess_executor --> pkg_subprocess_local
  pkg_session_snapshot --> pkg_http_proxy
  pkg_session_snapshot --> pkg_session
  pkg_agent --> pkg_invariants
  pkg_agent --> pkg_llm
  pkg_agent --> pkg_scope
  pkg_agent --> pkg_session
  pkg_agent --> pkg_session_projection
  pkg_agent --> pkg_system_prompt
  pkg_agent --> pkg_typert_protocol
  pkg_fs --> pkg_brand
  pkg_fs --> pkg_invariants
  pkg_fs --> pkg_llm
  pkg_fs --> pkg_sandbox
  pkg_spill_local --> pkg_session_persistence
  pkg_spill_local --> pkg_spill
  pkg_attachment_local --> pkg_attachment
  pkg_attachment_local --> pkg_home_paths
  pkg_attachment_local --> pkg_session
  pkg_attachment_local --> pkg_session_persistence
  pkg_device_local --> pkg_device
  pkg_motion --> pkg_sandbox
  pkg_sandbox_jail --> pkg_attachment
  pkg_sandbox_jail --> pkg_sandbox
  pkg_sandbox_jail --> pkg_session
  pkg_sandbox_jail --> pkg_skill
  pkg_sandbox_jail --> pkg_subprocess
  pkg_sandbox_jail --> pkg_system_prompt
  pkg_sandbox_local --> pkg_llm
  pkg_sandbox_local --> pkg_sandbox
  pkg_sandbox_local --> pkg_session
  pkg_session_persistence_jsonl --> pkg_session
  pkg_session_persistence_jsonl --> pkg_session_persistence
  pkg_session_projection_cache --> pkg_session
  pkg_session_projection_cache --> pkg_session_persistence
  pkg_session_projection_cache --> pkg_session_projection
  pkg_session_projection_cache --> pkg_storage_domain
  pkg_session_stats --> pkg_llm
  pkg_session_stats --> pkg_session
  pkg_session_stats --> pkg_session_projection
  pkg_session_turn_outline --> pkg_attachment
  pkg_session_turn_outline --> pkg_llm
  pkg_session_turn_outline --> pkg_session
  pkg_session_turn_outline --> pkg_session_projection
  pkg_settings_file --> pkg_atomic_write
  pkg_settings_file --> pkg_home_paths
  pkg_settings_file --> pkg_settings
  pkg_settings_sync --> pkg_settings
  pkg_settings_sync --> pkg_sync
  pkg_shell --> pkg_sandbox
  pkg_shell --> pkg_settings
  pkg_shell --> pkg_subprocess
  pkg_speech_to_text --> pkg_identity_user
  pkg_speech_to_text --> pkg_settings
  pkg_file_sync_syncthing --> pkg_credentials
  pkg_file_sync_syncthing --> pkg_file_sync
  pkg_file_sync_syncthing --> pkg_settings
  pkg_file_sync_syncthing --> pkg_subprocess
  pkg_file_sync_syncthing --> pkg_sync
  pkg_workspace --> pkg_invariants
  pkg_workspace --> pkg_session
  pkg_workspace --> pkg_session_handoff
  pkg_workspace --> pkg_session_persistence
  pkg_workspace --> pkg_storage
  pkg_workspace --> pkg_storage_domain
  pkg_workspace --> pkg_subprocess
  pkg_workspace --> pkg_sync
  pkg_workspace --> pkg_typert_protocol
  pkg_llm_deepseek --> pkg_atomic_write
  pkg_llm_deepseek --> pkg_attachment
  pkg_llm_deepseek --> pkg_credentials
  pkg_llm_deepseek --> pkg_deepseek_llm_api_extensions
  pkg_llm_deepseek --> pkg_fs
  pkg_llm_deepseek --> pkg_home_paths
  pkg_llm_deepseek --> pkg_launch_environment
  pkg_llm_deepseek --> pkg_llm
  pkg_llm_deepseek --> pkg_settings
  pkg_llm_deepseek --> pkg_timeout
  pkg_llm_pi_ai --> pkg_agent
  pkg_llm_pi_ai --> pkg_attachment
  pkg_llm_pi_ai --> pkg_authorization
  pkg_llm_pi_ai --> pkg_credentials
  pkg_llm_pi_ai --> pkg_fs
  pkg_llm_pi_ai --> pkg_identity_user
  pkg_llm_pi_ai --> pkg_launch_environment
  pkg_llm_pi_ai --> pkg_llm
  pkg_llm_pi_ai --> pkg_settings
  pkg_llm_pi_ai --> pkg_timeout
  pkg_llm_retry --> pkg_agent
  pkg_llm_retry --> pkg_brand
  pkg_llm_retry --> pkg_invariants
  pkg_llm_retry --> pkg_llm
  pkg_llm_retry --> pkg_session
  pkg_llm_retry --> pkg_session_projection
  pkg_llm_retry --> pkg_timeout
  pkg_agent_default_model --> pkg_agent
  pkg_agent_default_model --> pkg_credentials
  pkg_agent_default_model --> pkg_llm
  pkg_agent_default_model --> pkg_settings
  pkg_goal --> pkg_agent
  pkg_goal --> pkg_brand
  pkg_goal --> pkg_invariants
  pkg_goal --> pkg_llm
  pkg_goal --> pkg_scope
  pkg_goal --> pkg_session
  pkg_goal --> pkg_session_projection
  pkg_fs_local --> pkg_fs
  pkg_fs_observation_policy --> pkg_agent
  pkg_fs_observation_policy --> pkg_fs
  pkg_fs_observation_policy --> pkg_llm
  pkg_skill_filesystem --> pkg_fs
  pkg_skill_filesystem --> pkg_home_paths
  pkg_skill_filesystem --> pkg_skill
  pkg_web_search_deepseek --> pkg_agent
  pkg_web_search_deepseek --> pkg_credentials
  pkg_web_search_deepseek --> pkg_identity_user
  pkg_web_search_deepseek --> pkg_launch_environment
  pkg_web_search_deepseek --> pkg_session
  pkg_web_search_deepseek --> pkg_settings
  pkg_web_search_deepseek --> pkg_web
  pkg_hook_protocol --> pkg_invariants
  pkg_hook_protocol --> pkg_session
  pkg_hook_protocol --> pkg_shell
  pkg_hosted_app --> pkg_agent
  pkg_hosted_app --> pkg_identity_user
  pkg_hosted_app --> pkg_llm
  pkg_file_reference --> pkg_agent
  pkg_reply_language --> pkg_agent
  pkg_reply_language --> pkg_llm
  pkg_reply_language --> pkg_session
  pkg_reply_language --> pkg_session_projection
  pkg_time_context --> pkg_agent
  pkg_time_context --> pkg_invariants
  pkg_time_context --> pkg_llm
  pkg_time_context --> pkg_session
  pkg_time_context --> pkg_session_projection
  pkg_tmux_context --> pkg_agent
  pkg_tmux_context --> pkg_session
  pkg_tmux_context --> pkg_session_projection
  pkg_tmux_context --> pkg_shell
  pkg_document_extract_video --> pkg_document_extract
  pkg_document_extract_video --> pkg_speech_to_text
  pkg_document_extract_video --> pkg_subprocess
  pkg_fs_e2b --> pkg_e2b
  pkg_fs_e2b --> pkg_fs
  pkg_turn_review --> pkg_agent
  pkg_turn_review --> pkg_llm
  pkg_turn_review --> pkg_session
  pkg_turn_review --> pkg_timeout
  pkg_host_workspace_files --> pkg_client_connection
  pkg_host_workspace_files --> pkg_host_webserver
  pkg_host_workspace_files --> pkg_workspace
  pkg_user_approval --> pkg_agent
  pkg_user_approval --> pkg_brand
  pkg_user_approval --> pkg_invariants
  pkg_user_approval --> pkg_llm
  pkg_user_approval --> pkg_scope
  pkg_user_approval --> pkg_session
  pkg_user_approval --> pkg_system_prompt
  pkg_user_questions --> pkg_agent
  pkg_user_questions --> pkg_llm
  pkg_user_questions --> pkg_scope
  pkg_jobs --> pkg_agent
  pkg_jobs --> pkg_brand
  pkg_jobs --> pkg_invariants
  pkg_jobs --> pkg_session
  pkg_lsp_stdio --> pkg_brand
  pkg_lsp_stdio --> pkg_fs
  pkg_lsp_stdio --> pkg_llm
  pkg_lsp_stdio --> pkg_lsp
  pkg_lsp_stdio --> pkg_subprocess
  pkg_lsp_stdio --> pkg_timeout
  pkg_media --> pkg_agent
  pkg_media --> pkg_attachment
  pkg_media --> pkg_credentials
  pkg_media --> pkg_llm
  pkg_memory --> pkg_agent
  pkg_memory --> pkg_session
  pkg_motion_hyperframes --> pkg_motion
  pkg_motion_sandbox --> pkg_fs
  pkg_motion_sandbox --> pkg_motion
  pkg_motion_sandbox --> pkg_shell
  pkg_session_next_prompt --> pkg_agent
  pkg_session_next_prompt --> pkg_llm
  pkg_session_next_prompt --> pkg_session
  pkg_session_next_prompt --> pkg_session_projection
  pkg_session_next_prompt --> pkg_settings
  pkg_session_next_prompt --> pkg_timeout
  pkg_session_sync --> pkg_agent
  pkg_session_sync --> pkg_atomic_write
  pkg_session_sync --> pkg_attachment
  pkg_session_sync --> pkg_home_paths
  pkg_session_sync --> pkg_identity_user
  pkg_session_sync --> pkg_llm
  pkg_session_sync --> pkg_session
  pkg_session_sync --> pkg_session_handoff
  pkg_session_sync --> pkg_session_persistence
  pkg_session_sync --> pkg_sync
  pkg_session_sync --> pkg_system_prompt
  pkg_session_sync --> pkg_workspace
  pkg_session_title --> pkg_agent
  pkg_session_title --> pkg_brand
  pkg_session_title --> pkg_invariants
  pkg_session_title --> pkg_llm
  pkg_session_title --> pkg_session
  pkg_session_title --> pkg_session_projection
  pkg_bash_local --> pkg_settings
  pkg_bash_local --> pkg_shell
  pkg_bash_local --> pkg_subprocess
  pkg_bash_local --> pkg_timeout
  pkg_pwsh_local --> pkg_settings
  pkg_pwsh_local --> pkg_shell
  pkg_pwsh_local --> pkg_subprocess
  pkg_pwsh_local --> pkg_timeout
  pkg_api_speech_to_text --> pkg_identity_user
  pkg_api_speech_to_text --> pkg_speaker_diarization
  pkg_api_speech_to_text --> pkg_speech_to_text
  pkg_api_speech_to_text --> pkg_typert_protocol
  pkg_speech_to_text_aeven --> pkg_agent
  pkg_speech_to_text_aeven --> pkg_credentials
  pkg_speech_to_text_aeven --> pkg_identity_user
  pkg_speech_to_text_aeven --> pkg_speech_to_text
  pkg_speech_to_text_whisper --> pkg_speech_to_text
  pkg_speech_to_text_whisper --> pkg_subprocess
  pkg_terminal --> pkg_agent
  pkg_terminal --> pkg_brand
  pkg_loader_smoke --> pkg_agent
  pkg_loader_smoke --> pkg_http_proxy
  pkg_loader_smoke --> pkg_llm
  pkg_loader_smoke --> pkg_session
  pkg_workflow --> pkg_agent
  pkg_workflow --> pkg_brand
  pkg_workflow --> pkg_invariants
  pkg_workflow --> pkg_llm
  pkg_workflow --> pkg_session
  pkg_llm_aeven --> pkg_agent
  pkg_llm_aeven --> pkg_attachment
  pkg_llm_aeven --> pkg_credentials
  pkg_llm_aeven --> pkg_fs
  pkg_llm_aeven --> pkg_identity_user
  pkg_llm_aeven --> pkg_llm
  pkg_llm_aeven --> pkg_llm_deepseek
  pkg_llm_aeven --> pkg_settings
  pkg_llm_aeven --> pkg_timeout
  pkg_tools --> pkg_agent
  pkg_tools --> pkg_code_runtime
  pkg_tools --> pkg_invariants
  pkg_tools --> pkg_llm
  pkg_tools --> pkg_scope
  pkg_tools --> pkg_session
  pkg_tools --> pkg_system_prompt
  pkg_tools --> pkg_user_approval
  pkg_goal_round_driver --> pkg_agent
  pkg_goal_round_driver --> pkg_goal
  pkg_goal_round_driver --> pkg_invariants
  pkg_goal_round_driver --> pkg_llm
  pkg_goal_round_driver --> pkg_session
  pkg_headless --> pkg_agent
  pkg_headless --> pkg_agent_default_model
  pkg_headless --> pkg_llm
  pkg_headless --> pkg_session
  pkg_host_account_data --> pkg_attachment
  pkg_host_account_data --> pkg_client_connection
  pkg_host_account_data --> pkg_credentials
  pkg_host_account_data --> pkg_memory
  pkg_host_account_data --> pkg_session
  pkg_host_account_data --> pkg_session_persistence
  pkg_jobs_local --> pkg_agent
  pkg_jobs_local --> pkg_jobs
  pkg_jobs_local --> pkg_scope
  pkg_jobs_local --> pkg_timeout
  pkg_media_aeven --> pkg_agent
  pkg_media_aeven --> pkg_credentials
  pkg_media_aeven --> pkg_identity_user
  pkg_media_aeven --> pkg_llm
  pkg_media_aeven --> pkg_media
  pkg_media_aeven --> pkg_session
  pkg_media_deepinfra --> pkg_credentials
  pkg_media_deepinfra --> pkg_media
  pkg_media_openrouter --> pkg_credentials
  pkg_media_openrouter --> pkg_media
  pkg_media_pi_ai --> pkg_credentials
  pkg_media_pi_ai --> pkg_media
  pkg_memory_memos --> pkg_credentials
  pkg_memory_memos --> pkg_llm
  pkg_memory_memos --> pkg_memory
  pkg_memory_memos --> pkg_session
  pkg_memory_memos --> pkg_settings
  pkg_memory_memos --> pkg_sync
  pkg_memory_memos --> pkg_workspace
  pkg_session_title_llm --> pkg_llm
  pkg_session_title_llm --> pkg_session
  pkg_session_title_llm --> pkg_session_title
  pkg_session_title_llm --> pkg_timeout
  pkg_llm_cache_warm --> pkg_llm
  pkg_llm_cache_warm --> pkg_session
  pkg_llm_cache_warm --> pkg_timeout
  pkg_llm_cache_warm --> pkg_tools
  pkg_agent_tool_presentation --> pkg_tools
  pkg_tool_goal --> pkg_agent
  pkg_tool_goal --> pkg_goal
  pkg_tool_goal --> pkg_llm
  pkg_tool_goal --> pkg_session
  pkg_tool_goal --> pkg_session_projection
  pkg_tool_goal --> pkg_system_prompt
  pkg_tool_goal --> pkg_tools
  pkg_browser_chromium --> pkg_tools
  pkg_browser_chromium --> pkg_typert_protocol
  pkg_tool_image_search --> pkg_attachment
  pkg_tool_image_search --> pkg_llm
  pkg_tool_image_search --> pkg_tools
  pkg_tool_image_search --> pkg_web
  pkg_tool_web --> pkg_document_extract
  pkg_tool_web --> pkg_llm
  pkg_tool_web --> pkg_system_prompt
  pkg_tool_web --> pkg_tools
  pkg_tool_web --> pkg_web
  pkg_spill_policy --> pkg_llm
  pkg_spill_policy --> pkg_output_retention
  pkg_spill_policy --> pkg_session
  pkg_spill_policy --> pkg_spill
  pkg_spill_policy --> pkg_tools
  pkg_tool_todo --> pkg_agent
  pkg_tool_todo --> pkg_invariants
  pkg_tool_todo --> pkg_jobs
  pkg_tool_todo --> pkg_llm
  pkg_tool_todo --> pkg_session
  pkg_tool_todo --> pkg_session_projection
  pkg_tool_todo --> pkg_system_prompt
  pkg_tool_todo --> pkg_tools
  pkg_cordis_host_runner --> pkg_agent
  pkg_cordis_host_runner --> pkg_brand
  pkg_cordis_host_runner --> pkg_identity_user
  pkg_cordis_host_runner --> pkg_llm
  pkg_cordis_host_runner --> pkg_scope
  pkg_cordis_host_runner --> pkg_session
  pkg_cordis_host_runner --> pkg_tools
  pkg_cordis_host_runner --> pkg_typert_protocol
  pkg_message_feedback --> pkg_brand
  pkg_message_feedback --> pkg_host_account_data
  pkg_message_feedback --> pkg_identity_user
  pkg_message_feedback --> pkg_llm
  pkg_message_feedback --> pkg_session
  pkg_message_feedback --> pkg_session_persistence
  pkg_message_feedback --> pkg_storage_domain
  pkg_message_feedback --> pkg_sync
  pkg_message_feedback --> pkg_typert_protocol
  pkg_repeat_tool_reminder --> pkg_agent
  pkg_repeat_tool_reminder --> pkg_tools
  pkg_tool_call_timeout_policy --> pkg_llm
  pkg_tool_call_timeout_policy --> pkg_timeout
  pkg_tool_call_timeout_policy --> pkg_tools
  pkg_cloud_meter --> pkg_agent
  pkg_cloud_meter --> pkg_credentials
  pkg_cloud_meter --> pkg_llm_aeven
  pkg_cloud_meter --> pkg_sandbox_jail
  pkg_tool_ask_user --> pkg_agent
  pkg_tool_ask_user --> pkg_tools
  pkg_tool_ask_user --> pkg_user_questions
  pkg_tool_desktop_handoff --> pkg_agent
  pkg_tool_desktop_handoff --> pkg_scope
  pkg_tool_desktop_handoff --> pkg_timeout
  pkg_tool_desktop_handoff --> pkg_tools
  pkg_tool_location --> pkg_agent
  pkg_tool_location --> pkg_llm
  pkg_tool_location --> pkg_scope
  pkg_tool_location --> pkg_timeout
  pkg_tool_location --> pkg_tools
  pkg_tool_jobs --> pkg_agent
  pkg_tool_jobs --> pkg_jobs
  pkg_tool_jobs --> pkg_llm
  pkg_tool_jobs --> pkg_output_retention
  pkg_tool_jobs --> pkg_system_prompt
  pkg_tool_jobs --> pkg_tools
  pkg_mcp_client --> pkg_agent
  pkg_mcp_client --> pkg_attachment
  pkg_mcp_client --> pkg_llm
  pkg_mcp_client --> pkg_scope
  pkg_mcp_client --> pkg_subprocess
  pkg_mcp_client --> pkg_timeout
  pkg_mcp_client --> pkg_tools
  pkg_memory_invariants --> pkg_host_account_data
  pkg_memory_invariants --> pkg_sync
  pkg_tool_memory --> pkg_agent
  pkg_tool_memory --> pkg_memory
  pkg_tool_memory --> pkg_tools
  pkg_agent_presets --> pkg_agent
  pkg_agent_presets --> pkg_atomic_write
  pkg_agent_presets --> pkg_home_paths
  pkg_agent_presets --> pkg_invariants
  pkg_agent_presets --> pkg_scope
  pkg_agent_presets --> pkg_session
  pkg_agent_presets --> pkg_session_projection
  pkg_agent_presets --> pkg_settings
  pkg_agent_presets --> pkg_system_prompt
  pkg_agent_presets --> pkg_tools
  pkg_agent_presets --> pkg_typert_protocol
  pkg_personalization --> pkg_agent
  pkg_personalization --> pkg_host_account_data
  pkg_personalization --> pkg_identity_user
  pkg_personalization --> pkg_scope
  pkg_personalization --> pkg_sync
  pkg_personalization --> pkg_system_prompt
  pkg_personalization --> pkg_typert_protocol
  pkg_tool_elevation --> pkg_llm
  pkg_tool_elevation --> pkg_subprocess
  pkg_tool_elevation --> pkg_tools
  pkg_tool_elevation --> pkg_user_approval
  pkg_schedule --> pkg_agent
  pkg_schedule --> pkg_brand
  pkg_schedule --> pkg_invariants
  pkg_schedule --> pkg_llm
  pkg_schedule --> pkg_session
  pkg_schedule --> pkg_session_persistence
  pkg_schedule --> pkg_session_projection
  pkg_schedule --> pkg_tools
  pkg_session_checkpoint_policy --> pkg_agent
  pkg_session_checkpoint_policy --> pkg_llm
  pkg_session_checkpoint_policy --> pkg_session
  pkg_session_checkpoint_policy --> pkg_session_persistence
  pkg_session_checkpoint_policy --> pkg_tools
  pkg_session_title_all_prompts_llm --> pkg_llm
  pkg_session_title_all_prompts_llm --> pkg_session
  pkg_session_title_all_prompts_llm --> pkg_session_title
  pkg_session_title_all_prompts_llm --> pkg_session_title_llm
  pkg_session_title_first_prompt_llm --> pkg_llm
  pkg_session_title_first_prompt_llm --> pkg_session
  pkg_session_title_first_prompt_llm --> pkg_session_title
  pkg_session_title_first_prompt_llm --> pkg_session_title_llm
  pkg_working_directory --> pkg_agent
  pkg_working_directory --> pkg_host_account_data
  pkg_working_directory --> pkg_session
  pkg_working_directory --> pkg_session_persistence
  pkg_working_directory --> pkg_session_projection
  pkg_working_directory --> pkg_session_turn_outline
  pkg_working_directory --> pkg_system_prompt
  pkg_working_directory --> pkg_workspace
  pkg_shell_env --> pkg_home_paths
  pkg_shell_env --> pkg_session_persistence
  pkg_shell_env --> pkg_shell
  pkg_shell_env --> pkg_tools
  pkg_tool_read_aloud --> pkg_tools
  pkg_tool_terminal --> pkg_agent
  pkg_tool_terminal --> pkg_jobs
  pkg_tool_terminal --> pkg_llm
  pkg_tool_terminal --> pkg_output_retention
  pkg_tool_terminal --> pkg_system_prompt
  pkg_tool_terminal --> pkg_terminal
  pkg_tool_terminal --> pkg_tools
  pkg_agent_loop_testkit --> pkg_agent
  pkg_agent_loop_testkit --> pkg_llm
  pkg_agent_loop_testkit --> pkg_session
  pkg_agent_loop_testkit --> pkg_system_prompt
  pkg_agent_loop_testkit --> pkg_tools
  pkg_tool_workflow --> pkg_agent
  pkg_tool_workflow --> pkg_invariants
  pkg_tool_workflow --> pkg_llm
  pkg_tool_workflow --> pkg_session
  pkg_tool_workflow --> pkg_system_prompt
  pkg_tool_workflow --> pkg_tools
  pkg_tool_workflow --> pkg_workflow
  pkg_plugin_package_inventory_deepseek --> pkg_agent
  pkg_plugin_package_inventory_deepseek --> pkg_agent_presets
  pkg_plugin_package_inventory_deepseek --> pkg_deepseek_llm_api_extensions
  pkg_plugin_package_inventory_deepseek --> pkg_session
  pkg_agent_loop --> pkg_agent
  pkg_agent_loop --> pkg_invariants
  pkg_agent_loop --> pkg_llm
  pkg_agent_loop --> pkg_scope
  pkg_agent_loop --> pkg_session
  pkg_agent_loop --> pkg_session_persistence
  pkg_agent_loop --> pkg_session_projection
  pkg_agent_loop --> pkg_settings
  pkg_agent_loop --> pkg_system_prompt
  pkg_agent_loop --> pkg_tools
  pkg_agent_loop --> pkg_working_directory
  pkg_tool_search --> pkg_agent
  pkg_tool_search --> pkg_code_runtime
  pkg_tool_search --> pkg_llm
  pkg_tool_search --> pkg_mcp_client
  pkg_tool_search --> pkg_scope
  pkg_tool_search --> pkg_session
  pkg_tool_search --> pkg_system_prompt
  pkg_tool_search --> pkg_tools
  pkg_tool_fs_search --> pkg_llm
  pkg_tool_fs_search --> pkg_output_retention
  pkg_tool_fs_search --> pkg_session
  pkg_tool_fs_search --> pkg_spill
  pkg_tool_fs_search --> pkg_subprocess
  pkg_tool_fs_search --> pkg_system_prompt
  pkg_tool_fs_search --> pkg_timeout
  pkg_tool_fs_search --> pkg_tools
  pkg_tool_fs_search --> pkg_working_directory
  pkg_tool_skill --> pkg_agent
  pkg_tool_skill --> pkg_llm
  pkg_tool_skill --> pkg_skill
  pkg_tool_skill --> pkg_tools
  pkg_tool_skill --> pkg_working_directory
  pkg_hooks_codex --> pkg_agent
  pkg_hooks_codex --> pkg_hook_protocol
  pkg_hooks_codex --> pkg_llm
  pkg_hooks_codex --> pkg_session
  pkg_hooks_codex --> pkg_session_persistence
  pkg_hooks_codex --> pkg_session_projection
  pkg_hooks_codex --> pkg_tools
  pkg_hooks_codex --> pkg_working_directory
  pkg_session_query --> pkg_brand
  pkg_session_query --> pkg_llm
  pkg_session_query --> pkg_session
  pkg_session_query --> pkg_session_persistence
  pkg_session_query --> pkg_session_projection
  pkg_session_query --> pkg_session_projection_cache
  pkg_session_query --> pkg_session_title
  pkg_session_query --> pkg_tool_todo
  pkg_api_settings_controller --> pkg_agent_presets
  pkg_api_settings_controller --> pkg_credentials
  pkg_api_settings_controller --> pkg_identity_user
  pkg_api_settings_controller --> pkg_native_command
  pkg_api_settings_controller --> pkg_session
  pkg_api_settings_controller --> pkg_settings
  pkg_api_settings_controller --> pkg_typert_protocol
  pkg_api_terminal_controller --> pkg_scope
  pkg_api_terminal_controller --> pkg_working_directory
  pkg_web_app --> pkg_shell_env
  pkg_web_app --> pkg_system_prompt
  pkg_tool_capability --> pkg_agent
  pkg_tool_capability --> pkg_capability
  pkg_tool_capability --> pkg_llm
  pkg_tool_capability --> pkg_llm_retry
  pkg_tool_capability --> pkg_memory
  pkg_tool_capability --> pkg_message_feedback
  pkg_tool_capability --> pkg_session
  pkg_tool_capability --> pkg_sync
  pkg_tool_capability --> pkg_system_prompt
  pkg_tool_capability --> pkg_tools
  pkg_agent_instructions --> pkg_agent
  pkg_agent_instructions --> pkg_fs
  pkg_agent_instructions --> pkg_home_paths
  pkg_agent_instructions --> pkg_llm
  pkg_agent_instructions --> pkg_session
  pkg_agent_instructions --> pkg_session_projection
  pkg_agent_instructions --> pkg_tools
  pkg_agent_instructions --> pkg_working_directory
  pkg_file_reference_local --> pkg_agent
  pkg_file_reference_local --> pkg_file_reference
  pkg_file_reference_local --> pkg_system_prompt
  pkg_file_reference_local --> pkg_tools
  pkg_file_reference_local --> pkg_working_directory
  pkg_project_context --> pkg_agent
  pkg_project_context --> pkg_fs
  pkg_project_context --> pkg_llm
  pkg_project_context --> pkg_session
  pkg_project_context --> pkg_working_directory
  pkg_project_context --> pkg_workspace
  pkg_tool_cordis --> pkg_agent
  pkg_tool_cordis --> pkg_cordis_host_runner
  pkg_tool_cordis --> pkg_llm
  pkg_tool_cordis --> pkg_scope
  pkg_tool_cordis --> pkg_session
  pkg_tool_cordis --> pkg_system_prompt
  pkg_tool_cordis --> pkg_tools
  pkg_bash_edit_guard --> pkg_agent
  pkg_bash_edit_guard --> pkg_session
  pkg_bash_edit_guard --> pkg_tools
  pkg_bash_edit_guard --> pkg_working_directory
  pkg_host_plugin_inventory --> pkg_agent_presets
  pkg_host_plugin_inventory --> pkg_brand
  pkg_host_plugin_inventory --> pkg_typert_protocol
  pkg_tool_lsp --> pkg_llm
  pkg_tool_lsp --> pkg_lsp
  pkg_tool_lsp --> pkg_system_prompt
  pkg_tool_lsp --> pkg_timeout
  pkg_tool_lsp --> pkg_tools
  pkg_tool_lsp --> pkg_working_directory
  pkg_tool_mail --> pkg_agent
  pkg_tool_mail --> pkg_mail
  pkg_tool_mail --> pkg_tools
  pkg_tool_mail --> pkg_working_directory
  pkg_memory_context --> pkg_agent
  pkg_memory_context --> pkg_goal
  pkg_memory_context --> pkg_llm
  pkg_memory_context --> pkg_llm_retry
  pkg_memory_context --> pkg_memory
  pkg_memory_context --> pkg_message_feedback
  pkg_memory_context --> pkg_session
  pkg_memory_context --> pkg_session_persistence
  pkg_memory_context --> pkg_settings
  pkg_memory_context --> pkg_system_prompt
  pkg_memory_context --> pkg_tools
  pkg_memory_context --> pkg_workspace
  pkg_sandbox_policy --> pkg_agent
  pkg_sandbox_policy --> pkg_invariants
  pkg_sandbox_policy --> pkg_sandbox
  pkg_sandbox_policy --> pkg_session
  pkg_sandbox_policy --> pkg_session_projection
  pkg_sandbox_policy --> pkg_system_prompt
  pkg_sandbox_policy --> pkg_working_directory
  pkg_sandbox_policy --> pkg_workspace
  pkg_tool_working_directory --> pkg_session
  pkg_tool_working_directory --> pkg_tools
  pkg_tool_working_directory --> pkg_working_directory
  pkg_worktrees --> pkg_agent
  pkg_worktrees --> pkg_session
  pkg_worktrees --> pkg_session_projection
  pkg_worktrees --> pkg_subprocess
  pkg_worktrees --> pkg_system_prompt
  pkg_worktrees --> pkg_working_directory
  pkg_tool_bash_persistent --> pkg_agent
  pkg_tool_bash_persistent --> pkg_terminal
  pkg_tool_bash_persistent --> pkg_timeout
  pkg_tool_bash_persistent --> pkg_tools
  pkg_tool_bash_persistent --> pkg_working_directory
  pkg_tool_pwsh_persistent --> pkg_agent
  pkg_tool_pwsh_persistent --> pkg_terminal
  pkg_tool_pwsh_persistent --> pkg_timeout
  pkg_tool_pwsh_persistent --> pkg_tools
  pkg_tool_pwsh_persistent --> pkg_working_directory
  pkg_aeven_folder_sync --> pkg_agent
  pkg_aeven_folder_sync --> pkg_file_sync
  pkg_aeven_folder_sync --> pkg_host_account_data
  pkg_aeven_folder_sync --> pkg_session_persistence
  pkg_aeven_folder_sync --> pkg_sync
  pkg_aeven_folder_sync --> pkg_system_prompt
  pkg_aeven_folder_sync --> pkg_working_directory
  pkg_aeven_folder_sync --> pkg_workspace
  pkg_tool_vcs --> pkg_tools
  pkg_tool_vcs --> pkg_vcs
  pkg_tool_vcs --> pkg_working_directory
  pkg_llm_antigravity --> pkg_agent
  pkg_llm_antigravity --> pkg_attachment
  pkg_llm_antigravity --> pkg_identity_user
  pkg_llm_antigravity --> pkg_llm
  pkg_llm_antigravity --> pkg_sandbox
  pkg_llm_antigravity --> pkg_sandbox_policy
  pkg_llm_antigravity --> pkg_session
  pkg_llm_antigravity --> pkg_subprocess
  pkg_llm_antigravity --> pkg_timeout
  pkg_llm_antigravity --> pkg_tools
  pkg_llm_antigravity --> pkg_user_approval
  pkg_llm_antigravity --> pkg_working_directory
  pkg_fs_sandbox --> pkg_fs
  pkg_fs_sandbox --> pkg_fs_local
  pkg_fs_sandbox --> pkg_sandbox
  pkg_fs_sandbox --> pkg_sandbox_policy
  pkg_tool_fs --> pkg_agent
  pkg_tool_fs --> pkg_attachment
  pkg_tool_fs --> pkg_fs
  pkg_tool_fs --> pkg_llm
  pkg_tool_fs --> pkg_sandbox
  pkg_tool_fs --> pkg_sandbox_policy
  pkg_tool_fs --> pkg_session
  pkg_tool_fs --> pkg_skill
  pkg_tool_fs --> pkg_system_prompt
  pkg_tool_fs --> pkg_tools
  pkg_tool_fs --> pkg_user_approval
  pkg_tool_fs --> pkg_working_directory
  pkg_tool_str_replace_editor --> pkg_fs
  pkg_tool_str_replace_editor --> pkg_output_retention
  pkg_tool_str_replace_editor --> pkg_sandbox
  pkg_tool_str_replace_editor --> pkg_sandbox_policy
  pkg_tool_str_replace_editor --> pkg_tools
  pkg_subagent --> pkg_agent
  pkg_subagent --> pkg_agent_presets
  pkg_subagent --> pkg_attachment
  pkg_subagent --> pkg_identity_user
  pkg_subagent --> pkg_invariants
  pkg_subagent --> pkg_jobs
  pkg_subagent --> pkg_llm
  pkg_subagent --> pkg_sandbox
  pkg_subagent --> pkg_sandbox_policy
  pkg_subagent --> pkg_scope
  pkg_subagent --> pkg_session
  pkg_subagent --> pkg_session_handoff
  pkg_subagent --> pkg_session_persistence
  pkg_subagent --> pkg_session_projection
  pkg_subagent --> pkg_session_projection_cache
  pkg_subagent --> pkg_session_query
  pkg_subagent --> pkg_system_prompt
  pkg_subagent --> pkg_tools
  pkg_subagent --> pkg_typert_protocol
  pkg_subagent --> pkg_user_approval
  pkg_subagent --> pkg_util_time
  pkg_subagent --> pkg_working_directory
  pkg_subagent --> pkg_worktrees
  pkg_tool_browser --> pkg_agent
  pkg_tool_browser --> pkg_attachment
  pkg_tool_browser --> pkg_browser_chromium
  pkg_tool_browser --> pkg_llm
  pkg_tool_browser --> pkg_mcp_client
  pkg_tool_browser --> pkg_sandbox_policy
  pkg_tool_browser --> pkg_scope
  pkg_tool_browser --> pkg_timeout
  pkg_tool_browser --> pkg_tools
  pkg_tool_browser --> pkg_user_approval
  pkg_tool_browser --> pkg_user_questions
  pkg_session_query_sqlite --> pkg_session
  pkg_session_query_sqlite --> pkg_session_persistence
  pkg_session_query_sqlite --> pkg_session_query
  pkg_session_query_sqlite --> pkg_settings
  pkg_tool_session_query --> pkg_agent
  pkg_tool_session_query --> pkg_llm
  pkg_tool_session_query --> pkg_session
  pkg_tool_session_query --> pkg_session_projection
  pkg_tool_session_query --> pkg_session_query
  pkg_tool_session_query --> pkg_system_prompt
  pkg_tool_session_query --> pkg_timeout
  pkg_tool_session_query --> pkg_tools
  pkg_api_workspace_controller --> pkg_aeven_folder_sync
  pkg_api_workspace_controller --> pkg_api_gateway
  pkg_api_workspace_controller --> pkg_client_connection
  pkg_api_workspace_controller --> pkg_host_directory_picker
  pkg_api_workspace_controller --> pkg_identity_user
  pkg_api_workspace_controller --> pkg_session
  pkg_api_workspace_controller --> pkg_settings
  pkg_api_workspace_controller --> pkg_storage_domain
  pkg_api_workspace_controller --> pkg_typert_protocol
  pkg_api_workspace_controller --> pkg_workspace
  pkg_api_workspace_files --> pkg_aeven_folder_sync
  pkg_api_workspace_files --> pkg_agent
  pkg_api_workspace_files --> pkg_attachment
  pkg_api_workspace_files --> pkg_brand
  pkg_api_workspace_files --> pkg_client_connection
  pkg_api_workspace_files --> pkg_fs
  pkg_api_workspace_files --> pkg_identity_user
  pkg_api_workspace_files --> pkg_llm
  pkg_api_workspace_files --> pkg_sandbox_policy
  pkg_api_workspace_files --> pkg_session
  pkg_api_workspace_files --> pkg_session_persistence
  pkg_api_workspace_files --> pkg_session_projection
  pkg_api_workspace_files --> pkg_session_query
  pkg_api_workspace_files --> pkg_session_turn_outline
  pkg_api_workspace_files --> pkg_typert_protocol
  pkg_api_workspace_files --> pkg_working_directory
  pkg_api_workspace_files --> pkg_workspace
  pkg_tool_call_access_policy --> pkg_sandbox
  pkg_tool_call_access_policy --> pkg_sandbox_policy
  pkg_tool_call_access_policy --> pkg_tools
  pkg_commands --> pkg_agent
  pkg_commands --> pkg_agent_presets
  pkg_commands --> pkg_attachment
  pkg_commands --> pkg_brand
  pkg_commands --> pkg_identity_user
  pkg_commands --> pkg_invariants
  pkg_commands --> pkg_llm
  pkg_commands --> pkg_scope
  pkg_commands --> pkg_session
  pkg_commands --> pkg_session_query
  pkg_commands --> pkg_typert_protocol
  pkg_api_memory_manager --> pkg_identity_user
  pkg_api_memory_manager --> pkg_memory
  pkg_api_memory_manager --> pkg_memory_invariants
  pkg_api_memory_manager --> pkg_session
  pkg_api_memory_manager --> pkg_session_query
  pkg_api_memory_manager --> pkg_typert_protocol
  pkg_tool_worktrees --> pkg_tools
  pkg_tool_worktrees --> pkg_worktrees
  pkg_bash_sandbox --> pkg_bash_local
  pkg_bash_sandbox --> pkg_sandbox
  pkg_bash_sandbox --> pkg_sandbox_policy
  pkg_bash_sandbox --> pkg_shell
  pkg_pwsh_sandbox --> pkg_pwsh_local
  pkg_pwsh_sandbox --> pkg_sandbox
  pkg_pwsh_sandbox --> pkg_sandbox_policy
  pkg_pwsh_sandbox --> pkg_shell
  pkg_tool_pwsh --> pkg_agent
  pkg_tool_pwsh --> pkg_jobs
  pkg_tool_pwsh --> pkg_llm
  pkg_tool_pwsh --> pkg_sandbox
  pkg_tool_pwsh --> pkg_sandbox_policy
  pkg_tool_pwsh --> pkg_shell
  pkg_tool_pwsh --> pkg_shell_env
  pkg_tool_pwsh --> pkg_system_prompt
  pkg_tool_pwsh --> pkg_tools
  pkg_tool_pwsh --> pkg_user_approval
  pkg_tool_pwsh --> pkg_working_directory
  pkg_recordings --> pkg_aeven_folder_sync
  pkg_recordings --> pkg_host_account_data
  pkg_recordings --> pkg_sync
  pkg_mac_export --> pkg_aeven_folder_sync
  pkg_mac_export --> pkg_agent_presets
  pkg_mac_export --> pkg_file_sync
  pkg_mac_export --> pkg_session_handoff
  pkg_mac_export --> pkg_settings
  pkg_mac_export --> pkg_sync
  pkg_mac_export --> pkg_timeout
  pkg_mac_export --> pkg_tools
  pkg_mac_export --> pkg_working_directory
  pkg_terminal_bash --> pkg_agent
  pkg_terminal_bash --> pkg_sandbox
  pkg_terminal_bash --> pkg_sandbox_policy
  pkg_terminal_bash --> pkg_session
  pkg_terminal_bash --> pkg_session_projection
  pkg_terminal_bash --> pkg_subprocess
  pkg_terminal_bash --> pkg_terminal
  pkg_subagent_acp --> pkg_agent
  pkg_subagent_acp --> pkg_llm
  pkg_subagent_acp --> pkg_session
  pkg_subagent_acp --> pkg_subagent
  pkg_subagent_acp --> pkg_subprocess
  pkg_subagent_acp --> pkg_timeout
  pkg_subagent_acp --> pkg_working_directory
  pkg_subagent_claude_code --> pkg_llm
  pkg_subagent_claude_code --> pkg_session
  pkg_subagent_claude_code --> pkg_subagent
  pkg_subagent_claude_code --> pkg_subprocess
  pkg_subagent_claude_code --> pkg_timeout
  pkg_subagent_claude_code --> pkg_working_directory
  pkg_subagent_codex --> pkg_llm
  pkg_subagent_codex --> pkg_session
  pkg_subagent_codex --> pkg_subagent
  pkg_subagent_codex --> pkg_subprocess
  pkg_subagent_codex --> pkg_timeout
  pkg_subagent_codex --> pkg_working_directory
  pkg_subagent_in_process_driver --> pkg_agent
  pkg_subagent_in_process_driver --> pkg_llm
  pkg_subagent_in_process_driver --> pkg_session
  pkg_subagent_in_process_driver --> pkg_subagent
  pkg_subagent_in_process_driver --> pkg_system_prompt
  pkg_subagent_in_process_driver --> pkg_tools
  pkg_tool_subagent --> pkg_agent
  pkg_tool_subagent --> pkg_invariants
  pkg_tool_subagent --> pkg_jobs
  pkg_tool_subagent --> pkg_llm
  pkg_tool_subagent --> pkg_scope
  pkg_tool_subagent --> pkg_session
  pkg_tool_subagent --> pkg_session_projection
  pkg_tool_subagent --> pkg_settings
  pkg_tool_subagent --> pkg_subagent
  pkg_tool_subagent --> pkg_system_prompt
  pkg_tool_subagent --> pkg_tools
  pkg_tool_subagent_control --> pkg_llm
  pkg_tool_subagent_control --> pkg_session
  pkg_tool_subagent_control --> pkg_subagent
  pkg_tool_subagent_control --> pkg_tools
  pkg_plan_mode --> pkg_agent
  pkg_plan_mode --> pkg_commands
  pkg_plan_mode --> pkg_invariants
  pkg_plan_mode --> pkg_llm
  pkg_plan_mode --> pkg_session
  pkg_plan_mode --> pkg_session_projection
  pkg_plan_mode --> pkg_system_prompt
  pkg_plan_mode --> pkg_tools
  pkg_plan_mode --> pkg_user_questions
  pkg_hooks_claude_code --> pkg_agent
  pkg_hooks_claude_code --> pkg_hook_protocol
  pkg_hooks_claude_code --> pkg_llm
  pkg_hooks_claude_code --> pkg_session
  pkg_hooks_claude_code --> pkg_session_persistence
  pkg_hooks_claude_code --> pkg_session_projection
  pkg_hooks_claude_code --> pkg_subagent
  pkg_hooks_claude_code --> pkg_tools
  pkg_hooks_claude_code --> pkg_working_directory
  pkg_api_session_controller --> pkg_agent
  pkg_api_session_controller --> pkg_agent_default_model
  pkg_api_session_controller --> pkg_agent_presets
  pkg_api_session_controller --> pkg_api_gateway
  pkg_api_session_controller --> pkg_attachment
  pkg_api_session_controller --> pkg_client_connection
  pkg_api_session_controller --> pkg_commands
  pkg_api_session_controller --> pkg_credentials
  pkg_api_session_controller --> pkg_document_extract
  pkg_api_session_controller --> pkg_file_reference
  pkg_api_session_controller --> pkg_fs
  pkg_api_session_controller --> pkg_goal
  pkg_api_session_controller --> pkg_host_webserver
  pkg_api_session_controller --> pkg_identity_user
  pkg_api_session_controller --> pkg_jobs
  pkg_api_session_controller --> pkg_llm
  pkg_api_session_controller --> pkg_native_command
  pkg_api_session_controller --> pkg_scope
  pkg_api_session_controller --> pkg_session
  pkg_api_session_controller --> pkg_session_handoff
  pkg_api_session_controller --> pkg_session_persistence
  pkg_api_session_controller --> pkg_session_projection
  pkg_api_session_controller --> pkg_session_projection_cache
  pkg_api_session_controller --> pkg_session_query
  pkg_api_session_controller --> pkg_session_title
  pkg_api_session_controller --> pkg_skill
  pkg_api_session_controller --> pkg_storage_domain
  pkg_api_session_controller --> pkg_subagent
  pkg_api_session_controller --> pkg_typert_protocol
  pkg_api_session_controller --> pkg_typert_registry
  pkg_api_session_controller --> pkg_user_approval
  pkg_api_session_controller --> pkg_user_questions
  pkg_api_session_controller --> pkg_util_time
  pkg_api_session_controller --> pkg_util_workspace_path
  pkg_api_session_controller --> pkg_working_directory
  pkg_api_session_controller --> pkg_workspace
  pkg_compaction --> pkg_brand
  pkg_compaction --> pkg_commands
  pkg_compaction --> pkg_invariants
  pkg_compaction --> pkg_llm
  pkg_compaction --> pkg_session
  pkg_command_feedback --> pkg_commands
  pkg_command_feedback --> pkg_session
  pkg_permission_presets --> pkg_agent
  pkg_permission_presets --> pkg_commands
  pkg_permission_presets --> pkg_invariants
  pkg_permission_presets --> pkg_sandbox
  pkg_permission_presets --> pkg_sandbox_policy
  pkg_permission_presets --> pkg_session
  pkg_permission_presets --> pkg_session_projection
  pkg_permission_presets --> pkg_settings
  pkg_permission_presets --> pkg_shell
  pkg_permission_presets --> pkg_user_approval
  pkg_tool_media --> pkg_attachment
  pkg_tool_media --> pkg_commands
  pkg_tool_media --> pkg_fs
  pkg_tool_media --> pkg_media
  pkg_tool_media --> pkg_settings
  pkg_tool_media --> pkg_tools
  pkg_tool_media --> pkg_user_questions
  pkg_tool_media --> pkg_working_directory
  pkg_sdk_protocol --> pkg_llm
  pkg_sdk_protocol --> pkg_session
  pkg_sdk_protocol --> pkg_subagent
  pkg_tool_recordings --> pkg_agent
  pkg_tool_recordings --> pkg_recordings
  pkg_tool_recordings --> pkg_tools
  pkg_agent_team --> pkg_agent
  pkg_agent_team --> pkg_llm
  pkg_agent_team --> pkg_session
  pkg_agent_team --> pkg_session_projection
  pkg_agent_team --> pkg_subagent
  pkg_tool_ralph --> pkg_agent
  pkg_tool_ralph --> pkg_llm
  pkg_tool_ralph --> pkg_subagent
  pkg_tool_ralph --> pkg_system_prompt
  pkg_tool_ralph --> pkg_tools
  pkg_tool_ralph --> pkg_workflow
  pkg_workflow_worker_thread --> pkg_agent
  pkg_workflow_worker_thread --> pkg_llm
  pkg_workflow_worker_thread --> pkg_session
  pkg_workflow_worker_thread --> pkg_subagent
  pkg_workflow_worker_thread --> pkg_tools
  pkg_workflow_worker_thread --> pkg_workflow
  pkg_workspace_file_sync --> pkg_agent
  pkg_workspace_file_sync --> pkg_api_workspace_files
  pkg_workspace_file_sync --> pkg_file_sync
  pkg_workspace_file_sync --> pkg_fs
  pkg_workspace_file_sync --> pkg_sandbox
  pkg_workspace_file_sync --> pkg_session
  pkg_workspace_file_sync --> pkg_session_persistence
  pkg_workspace_file_sync --> pkg_subprocess
  pkg_workspace_file_sync --> pkg_sync
  pkg_workspace_file_sync --> pkg_sync_vault
  pkg_workspace_file_sync --> pkg_tools
  pkg_workspace_file_sync --> pkg_working_directory
  pkg_workspace_file_sync --> pkg_workspace
  pkg_workspace_git_sync --> pkg_agent
  pkg_workspace_git_sync --> pkg_api_workspace_files
  pkg_workspace_git_sync --> pkg_file_sync
  pkg_workspace_git_sync --> pkg_sandbox
  pkg_workspace_git_sync --> pkg_session
  pkg_workspace_git_sync --> pkg_session_handoff
  pkg_workspace_git_sync --> pkg_shell
  pkg_workspace_git_sync --> pkg_subprocess
  pkg_workspace_git_sync --> pkg_sync
  pkg_workspace_git_sync --> pkg_sync_vault
  pkg_workspace_git_sync --> pkg_workspace
  pkg_llm_claude_code --> pkg_agent
  pkg_llm_claude_code --> pkg_attachment
  pkg_llm_claude_code --> pkg_identity_user
  pkg_llm_claude_code --> pkg_llm
  pkg_llm_claude_code --> pkg_sandbox
  pkg_llm_claude_code --> pkg_sandbox_policy
  pkg_llm_claude_code --> pkg_session
  pkg_llm_claude_code --> pkg_subagent_claude_code
  pkg_llm_claude_code --> pkg_subprocess
  pkg_llm_claude_code --> pkg_timeout
  pkg_llm_claude_code --> pkg_tools
  pkg_llm_claude_code --> pkg_user_approval
  pkg_llm_claude_code --> pkg_working_directory
  pkg_token_meter --> pkg_compaction
  pkg_token_meter --> pkg_llm
  pkg_token_meter --> pkg_llm_cache_warm
  pkg_token_meter --> pkg_llm_retry
  pkg_token_meter --> pkg_session
  pkg_token_meter --> pkg_session_projection
  pkg_automations --> pkg_agent
  pkg_automations --> pkg_agent_default_model
  pkg_automations --> pkg_agent_presets
  pkg_automations --> pkg_brand
  pkg_automations --> pkg_client_connection
  pkg_automations --> pkg_identity_user
  pkg_automations --> pkg_llm
  pkg_automations --> pkg_mail
  pkg_automations --> pkg_memory
  pkg_automations --> pkg_permission_presets
  pkg_automations --> pkg_session
  pkg_automations --> pkg_session_handoff
  pkg_automations --> pkg_session_title
  pkg_automations --> pkg_storage_domain
  pkg_automations --> pkg_sync
  pkg_automations --> pkg_tools
  pkg_automations --> pkg_user_approval
  pkg_automations --> pkg_workspace
  pkg_command_goal --> pkg_api_session_controller
  pkg_command_goal --> pkg_commands
  pkg_command_goal --> pkg_goal
  pkg_command_goal --> pkg_llm
  pkg_command_goal --> pkg_permission_presets
  pkg_subagent_fork_in_process --> pkg_agent
  pkg_subagent_fork_in_process --> pkg_session
  pkg_subagent_fork_in_process --> pkg_subagent
  pkg_subagent_fork_in_process --> pkg_subagent_in_process_driver
  pkg_subagent_spawn_in_process --> pkg_subagent
  pkg_subagent_spawn_in_process --> pkg_subagent_in_process_driver
  pkg_command_compact --> pkg_commands
  pkg_command_compact --> pkg_compaction
  pkg_session_reference --> pkg_agent
  pkg_session_reference --> pkg_compaction
  pkg_session_reference --> pkg_identity_user
  pkg_session_reference --> pkg_llm
  pkg_session_reference --> pkg_output_retention
  pkg_session_reference --> pkg_session
  pkg_session_reference --> pkg_session_projection
  pkg_session_reference --> pkg_session_projection_cache
  pkg_session_reference --> pkg_session_query
  pkg_session_reference --> pkg_session_title
  pkg_session_reference --> pkg_typert_protocol
  pkg_host_project_offer --> pkg_aeven_folder_sync
  pkg_host_project_offer --> pkg_agent
  pkg_host_project_offer --> pkg_api_session_controller
  pkg_host_project_offer --> pkg_attachment
  pkg_host_project_offer --> pkg_brand
  pkg_host_project_offer --> pkg_credentials
  pkg_host_project_offer --> pkg_file_sync
  pkg_host_project_offer --> pkg_home_paths
  pkg_host_project_offer --> pkg_identity_user
  pkg_host_project_offer --> pkg_llm
  pkg_host_project_offer --> pkg_session
  pkg_host_project_offer --> pkg_session_persistence
  pkg_host_project_offer --> pkg_session_title
  pkg_host_project_offer --> pkg_sync
  pkg_host_project_offer --> pkg_sync_vault
  pkg_host_project_offer --> pkg_typert_protocol
  pkg_host_project_offer --> pkg_workspace
  pkg_api_motion --> pkg_api_session_controller
  pkg_api_motion --> pkg_attachment
  pkg_api_motion --> pkg_brand
  pkg_api_motion --> pkg_client_connection
  pkg_api_motion --> pkg_llm
  pkg_api_motion --> pkg_motion
  pkg_api_motion --> pkg_sandbox_policy
  pkg_api_motion --> pkg_session
  pkg_api_motion --> pkg_tools
  pkg_api_motion --> pkg_working_directory
  pkg_tool_motion --> pkg_attachment
  pkg_tool_motion --> pkg_fs
  pkg_tool_motion --> pkg_motion
  pkg_tool_motion --> pkg_sandbox
  pkg_tool_motion --> pkg_sandbox_policy
  pkg_tool_motion --> pkg_skill
  pkg_tool_motion --> pkg_tool_media
  pkg_tool_motion --> pkg_tools
  pkg_tool_motion --> pkg_working_directory
  pkg_sdk_client --> pkg_llm
  pkg_sdk_client --> pkg_sdk_protocol
  pkg_sdk_client --> pkg_session
  pkg_sdk_jsonrpc_server --> pkg_agent
  pkg_sdk_jsonrpc_server --> pkg_attachment
  pkg_sdk_jsonrpc_server --> pkg_llm
  pkg_sdk_jsonrpc_server --> pkg_llm_deepseek
  pkg_sdk_jsonrpc_server --> pkg_scope
  pkg_sdk_jsonrpc_server --> pkg_sdk_protocol
  pkg_sdk_jsonrpc_server --> pkg_session
  pkg_sdk_jsonrpc_server --> pkg_subagent
  pkg_tool_agent_team --> pkg_agent
  pkg_tool_agent_team --> pkg_agent_team
  pkg_tool_agent_team --> pkg_session
  pkg_tool_agent_team --> pkg_tools
  pkg_client_test_runtime --> pkg_api_session_controller
  pkg_client_test_runtime --> pkg_api_workspace_controller
  pkg_client_test_runtime --> pkg_attachment
  pkg_client_test_runtime --> pkg_client_connection
  pkg_client_test_runtime --> pkg_client_store
  pkg_client_test_runtime --> pkg_client_ui_chat
  pkg_client_test_runtime --> pkg_client_ui_conversation
  pkg_client_test_runtime --> pkg_client_ui_renderer
  pkg_client_test_runtime --> pkg_client_ui_session
  pkg_client_test_runtime --> pkg_client_ui_settings
  pkg_client_test_runtime --> pkg_client_ui_slots
  pkg_client_test_runtime --> pkg_session
  pkg_client_test_runtime --> pkg_subagent
  pkg_client_test_runtime --> pkg_typert_protocol
  pkg_llm_replay --> pkg_compaction
  pkg_llm_replay --> pkg_deepseek_llm_api_extensions
  pkg_llm_replay --> pkg_llm
  pkg_llm_replay --> pkg_session
  pkg_webhook --> pkg_agent
  pkg_webhook --> pkg_agent_default_model
  pkg_webhook --> pkg_agent_presets
  pkg_webhook --> pkg_invariants
  pkg_webhook --> pkg_llm
  pkg_webhook --> pkg_permission_presets
  pkg_webhook --> pkg_session
  pkg_webhook --> pkg_session_title
  pkg_webhook --> pkg_workspace
  pkg_subagent_avn_sdk --> pkg_agent
  pkg_subagent_avn_sdk --> pkg_llm
  pkg_subagent_avn_sdk --> pkg_sdk_client
  pkg_subagent_avn_sdk --> pkg_session
  pkg_subagent_avn_sdk --> pkg_subagent
  pkg_subagent_avn_sdk --> pkg_subprocess
  pkg_subagent_avn_sdk --> pkg_working_directory
  pkg_acp --> pkg_agent
  pkg_acp --> pkg_attachment
  pkg_acp --> pkg_llm
  pkg_acp --> pkg_mcp_client
  pkg_acp --> pkg_session
  pkg_acp --> pkg_session_persistence
  pkg_acp --> pkg_token_meter
  pkg_acp --> pkg_user_approval
  pkg_compaction_tool_result_pruner --> pkg_compaction
  pkg_compaction_tool_result_pruner --> pkg_llm
  pkg_compaction_tool_result_pruner --> pkg_session
  pkg_compaction_tool_result_pruner --> pkg_token_meter
  pkg_host_account_integrations --> pkg_agent
  pkg_host_account_integrations --> pkg_agent_presets
  pkg_host_account_integrations --> pkg_automations
  pkg_host_account_integrations --> pkg_credentials
  pkg_host_account_integrations --> pkg_host_account_data
  pkg_host_account_integrations --> pkg_host_webserver
  pkg_host_account_integrations --> pkg_identity_user
  pkg_host_account_integrations --> pkg_mail
  pkg_host_account_integrations --> pkg_mcp_client
  pkg_host_account_integrations --> pkg_sandbox_jail
  pkg_host_account_integrations --> pkg_skill
  pkg_host_account_integrations --> pkg_skill_catalog
  pkg_host_account_integrations --> pkg_storage_domain
  pkg_host_account_integrations --> pkg_sync
  pkg_host_account_integrations --> pkg_tools
  pkg_host_account_integrations --> pkg_typert_protocol
  pkg_host_account_integrations --> pkg_workspace
  pkg_host_app_preview --> pkg_aeven_folder_sync
  pkg_host_app_preview --> pkg_agent
  pkg_host_app_preview --> pkg_api_session_controller
  pkg_host_app_preview --> pkg_api_workspace_files
  pkg_host_app_preview --> pkg_automations
  pkg_host_app_preview --> pkg_brand
  pkg_host_app_preview --> pkg_client_connection
  pkg_host_app_preview --> pkg_credentials
  pkg_host_app_preview --> pkg_device
  pkg_host_app_preview --> pkg_file_sync
  pkg_host_app_preview --> pkg_fs
  pkg_host_app_preview --> pkg_host_webserver
  pkg_host_app_preview --> pkg_identity_user
  pkg_host_app_preview --> pkg_native_command
  pkg_host_app_preview --> pkg_sandbox
  pkg_host_app_preview --> pkg_session
  pkg_host_app_preview --> pkg_session_handoff
  pkg_host_app_preview --> pkg_session_persistence
  pkg_host_app_preview --> pkg_subprocess
  pkg_host_app_preview --> pkg_sync
  pkg_host_app_preview --> pkg_tools
  pkg_host_app_preview --> pkg_user_approval
  pkg_host_app_preview --> pkg_working_directory
  pkg_push_notify --> pkg_agent
  pkg_push_notify --> pkg_automations
  pkg_push_notify --> pkg_credentials
  pkg_push_notify --> pkg_session
  pkg_push_notify --> pkg_session_title
  pkg_push_notify --> pkg_tool_location
  pkg_push_notify --> pkg_user_approval
  pkg_push_notify --> pkg_user_questions
  pkg_webhook_github --> pkg_credentials
  pkg_webhook_github --> pkg_host_webserver
  pkg_webhook_github --> pkg_session
  pkg_webhook_github --> pkg_webhook
  pkg_compaction_basic --> pkg_agent
  pkg_compaction_basic --> pkg_commands
  pkg_compaction_basic --> pkg_compaction
  pkg_compaction_basic --> pkg_compaction_tool_result_pruner
  pkg_compaction_basic --> pkg_llm
  pkg_compaction_basic --> pkg_session
  pkg_compaction_basic --> pkg_token_meter
  pkg_tool_device --> pkg_attachment
  pkg_tool_device --> pkg_device
  pkg_tool_device --> pkg_host_app_preview
  pkg_tool_device --> pkg_llm
  pkg_tool_device --> pkg_tools
  pkg_tool_device --> pkg_user_questions
  pkg_host_artifact_previews --> pkg_api_workspace_files
  pkg_host_artifact_previews --> pkg_attachment
  pkg_host_artifact_previews --> pkg_brand
  pkg_host_artifact_previews --> pkg_client_connection
  pkg_host_artifact_previews --> pkg_file_sync
  pkg_host_artifact_previews --> pkg_fs
  pkg_host_artifact_previews --> pkg_host_app_preview
  pkg_host_artifact_previews --> pkg_identity_user
  pkg_host_artifact_previews --> pkg_motion_hyperframes
  pkg_host_artifact_previews --> pkg_session
  pkg_host_artifact_previews --> pkg_session_persistence
  pkg_host_artifact_previews --> pkg_sync
  pkg_host_artifact_previews --> pkg_timeout
  pkg_tool_bash --> pkg_agent
  pkg_tool_bash --> pkg_attachment
  pkg_tool_bash --> pkg_fs
  pkg_tool_bash --> pkg_host_app_preview
  pkg_tool_bash --> pkg_jobs
  pkg_tool_bash --> pkg_llm
  pkg_tool_bash --> pkg_sandbox
  pkg_tool_bash --> pkg_sandbox_policy
  pkg_tool_bash --> pkg_shell
  pkg_tool_bash --> pkg_shell_env
  pkg_tool_bash --> pkg_skill
  pkg_tool_bash --> pkg_system_prompt
  pkg_tool_bash --> pkg_tools
  pkg_tool_bash --> pkg_user_approval
  pkg_tool_bash --> pkg_working_directory
  pkg_host_artifacts --> pkg_aeven_folder_sync
  pkg_host_artifacts --> pkg_api_session_controller
  pkg_host_artifacts --> pkg_api_workspace_files
  pkg_host_artifacts --> pkg_attachment
  pkg_host_artifacts --> pkg_brand
  pkg_host_artifacts --> pkg_document_extract
  pkg_host_artifacts --> pkg_fs
  pkg_host_artifacts --> pkg_host_app_preview
  pkg_host_artifacts --> pkg_host_artifact_previews
  pkg_host_artifacts --> pkg_identity_user
  pkg_host_artifacts --> pkg_session
  pkg_host_artifacts --> pkg_session_handoff
  pkg_host_artifacts --> pkg_session_persistence
  pkg_host_artifacts --> pkg_session_query
  pkg_host_artifacts --> pkg_session_turn_outline
  pkg_host_artifacts --> pkg_tools
  pkg_host_artifacts --> pkg_typert_protocol
  pkg_host_artifacts --> pkg_working_directory
  pkg_host_message_share --> pkg_api_workspace_files
  pkg_host_message_share --> pkg_attachment
  pkg_host_message_share --> pkg_brand
  pkg_host_message_share --> pkg_credentials
  pkg_host_message_share --> pkg_fs
  pkg_host_message_share --> pkg_host_app_preview
  pkg_host_message_share --> pkg_host_artifact_previews
  pkg_host_message_share --> pkg_identity_user
  pkg_host_message_share --> pkg_llm
  pkg_host_message_share --> pkg_session
  pkg_host_message_share --> pkg_session_persistence
  pkg_host_message_share --> pkg_settings
  pkg_host_message_share --> pkg_typert_protocol
  pkg_host_message_share --> pkg_workspace
```

| 包 | 分组 | Peer 依赖 |
| --- | --- | --- |
| [`atomic-write`](../packages/util/atomic-write) | `util` | — |
| [`brand`](../packages/util/brand) | `util` | — |
| [`brand-page`](../packages/util/brand-page) | `util` | — |
| [`concurrency`](../packages/util/concurrency) | `util` | — |
| [`deque`](../packages/util/deque) | `util` | — |
| [`git-executable`](../packages/util/git-executable) | `util` | — |
| [`home-paths`](../packages/util/home-paths) | `util` | — |
| [`http-proxy`](../packages/util/http-proxy) | `util` | — |
| [`launch-environment`](../packages/util/launch-environment) | `util` | — |
| [`native-command`](../packages/util/native-command) | `util` | — |
| [`npm-tarball`](../packages/util/npm-tarball) | `util` | — |
| [`output-retention`](../packages/util/output-retention) | `util` | — |
| [`timeout`](../packages/util/timeout) | `util` | — |
| [`util-crypto`](../packages/util/crypto) | `util` | — |
| [`util-time`](../packages/util/time) | `util` | — |
| [`util-values`](../packages/util/values) | `util` | — |
| [`util-workspace-path`](../packages/util/workspace-path) | `util` | — |
| [`deepseek-llm-api-extensions`](../packages/llm/deepseek-llm-api-extensions) | `llm` | — |
| [`llm`](../packages/llm/llm) | `llm` | — |
| [`skill-catalog`](../packages/skill/skill-catalog) | `skill` | — |
| [`browser-engine`](../packages/web/browser-engine) | `web` | — |
| [`api-gateway`](../packages/api/gateway) | `api` | — |
| [`api-job-controller`](../packages/api/job-controller) | `api` | — |
| [`cmdline`](../packages/boot/cmdline) | `boot` | — |
| [`acp-app`](../packages/bundle/acp-app) | `bundle` | — |
| [`base`](../packages/bundle/base) | `bundle` | — |
| [`sdk-app`](../packages/bundle/sdk-app) | `bundle` | — |
| [`sdk-minimal`](../packages/bundle/sdk-minimal) | `bundle` | — |
| [`client-connection`](../packages/client/connection) | `client` | — |
| [`client-hmr`](../packages/client/hmr) | `client` | — |
| [`client-hypermarkdown`](../packages/client/hypermarkdown) | `client` | — |
| [`client-locale`](../packages/client/locale) | `client` | — |
| [`client-modules`](../packages/client/modules) | `client` | — |
| [`client-store`](../packages/client/store) | `client` | — |
| [`client-ui-account-aeven`](../packages/client/ui-account-aeven) | `client` | — |
| [`client-ui-approval`](../packages/client/ui-approval) | `client` | — |
| [`client-ui-artifacts`](../packages/client/ui-artifacts) | `client` | — |
| [`client-ui-attachment`](../packages/client/ui-attachment) | `client` | — |
| [`client-ui-auth-aeven`](../packages/client/ui-auth-aeven) | `client` | — |
| [`client-ui-automations`](../packages/client/ui-automations) | `client` | — |
| [`client-ui-brand-official`](../packages/client/ui-brand-official) | `client` | — |
| [`client-ui-chat`](../packages/client/ui-chat) | `client` | — |
| [`client-ui-commands`](../packages/client/ui-commands) | `client` | — |
| [`client-ui-conversation`](../packages/client/ui-conversation) | `client` | — |
| [`client-ui-deliverables`](../packages/client/ui-deliverables) | `client` | — |
| [`client-ui-desktop-handoff`](../packages/client/ui-desktop-handoff) | `client` | — |
| [`client-ui-directory-picker-browse`](../packages/client/ui-directory-picker-browse) | `client` | — |
| [`client-ui-directory-picker-native`](../packages/client/ui-directory-picker-native) | `client` | — |
| [`client-ui-goal`](../packages/client/ui-goal) | `client` | — |
| [`client-ui-imagine`](../packages/client/ui-imagine) | `client` | — |
| [`client-ui-input-trigger`](../packages/client/ui-input-trigger) | `client` | — |
| [`client-ui-jobs`](../packages/client/ui-jobs) | `client` | — |
| [`client-ui-layout`](../packages/client/ui-layout) | `client` | — |
| [`client-ui-location`](../packages/client/ui-location) | `client` | — |
| [`client-ui-message-feedback`](../packages/client/ui-message-feedback) | `client` | — |
| [`client-ui-message-share`](../packages/client/ui-message-share) | `client` | — |
| [`client-ui-model-selection`](../packages/client/ui-model-selection) | `client` | — |
| [`client-ui-permission-presets`](../packages/client/ui-permission-presets) | `client` | — |
| [`client-ui-plan`](../packages/client/ui-plan) | `client` | — |
| [`client-ui-primitives`](../packages/client/ui-primitives) | `client` | — |
| [`client-ui-push`](../packages/client/ui-push) | `client` | — |
| [`client-ui-reference`](../packages/client/ui-reference) | `client` | — |
| [`client-ui-renderer`](../packages/client/ui-renderer) | `client` | — |
| [`client-ui-safety`](../packages/client/ui-safety) | `client` | — |
| [`client-ui-session`](../packages/client/ui-session) | `client` | — |
| [`client-ui-settings`](../packages/client/ui-settings) | `client` | — |
| [`client-ui-settings-general`](../packages/client/ui-settings-general) | `client` | — |
| [`client-ui-settings-integrations`](../packages/client/ui-settings-integrations) | `client` | — |
| [`client-ui-settings-memory`](../packages/client/ui-settings-memory) | `client` | — |
| [`client-ui-settings-models`](../packages/client/ui-settings-models) | `client` | — |
| [`client-ui-settings-personalization`](../packages/client/ui-settings-personalization) | `client` | — |
| [`client-ui-settings-plugin-inventory`](../packages/client/ui-settings-plugin-inventory) | `client` | — |
| [`client-ui-settings-plugins`](../packages/client/ui-settings-plugins) | `client` | — |
| [`client-ui-settings-sync`](../packages/client/ui-settings-sync) | `client` | — |
| [`client-ui-sidebar`](../packages/client/ui-sidebar) | `client` | — |
| [`client-ui-sidebar-browser`](../packages/client/ui-sidebar-browser) | `client` | — |
| [`client-ui-sidebar-device`](../packages/client/ui-sidebar-device) | `client` | — |
| [`client-ui-sidebar-files`](../packages/client/ui-sidebar-files) | `client` | — |
| [`client-ui-sidebar-meeting`](../packages/client/ui-sidebar-meeting) | `client` | — |
| [`client-ui-sidebar-right`](../packages/client/ui-sidebar-right) | `client` | — |
| [`client-ui-sidebar-select`](../packages/client/ui-sidebar-select) | `client` | — |
| [`client-ui-sidebar-terminal`](../packages/client/ui-sidebar-terminal) | `client` | — |
| [`client-ui-skill`](../packages/client/ui-skill) | `client` | — |
| [`client-ui-slots`](../packages/client/ui-slots) | `client` | — |
| [`client-ui-subagent`](../packages/client/ui-subagent) | `client` | — |
| [`client-ui-theme`](../packages/client/ui-theme) | `client` | — |
| [`client-ui-tool`](../packages/client/ui-tool) | `client` | — |
| [`client-ui-trajectory`](../packages/client/ui-trajectory) | `client` | — |
| [`client-ui-tts`](../packages/client/ui-tts) | `client` | — |
| [`client-ui-update`](../packages/client/ui-update) | `client` | — |
| [`client-ui-user-questions`](../packages/client/ui-user-questions) | `client` | — |
| [`client-ui-voice-input`](../packages/client/ui-voice-input) | `client` | — |
| [`client-ui-workflow-run`](../packages/client/ui-workflow-run) | `client` | — |
| [`client-ui-workspace`](../packages/client/ui-workspace) | `client` | — |
| [`client-ui-workspace-name`](../packages/client/ui-workspace-name) | `client` | — |
| [`client-web`](../packages/client/web) | `client` | — |
| [`code-runtime`](../packages/code-runtime/code-runtime) | `code-runtime` | — |
| [`computer-use-benchmark`](../packages/computer-use/computer-use-benchmark) | `computer-use` | — |
| [`computer-use-cua-driver-mcp`](../packages/computer-use/computer-use-cua-driver-mcp) | `computer-use` | — |
| [`computer-use-executor`](../packages/computer-use/computer-use-executor) | `computer-use` | — |
| [`computer-use-formats`](../packages/computer-use/computer-use-formats) | `computer-use` | — |
| [`computer-use-layout`](../packages/computer-use/computer-use-layout) | `computer-use` | — |
| [`computer-use-macos`](../packages/computer-use/computer-use-macos) | `computer-use` | — |
| [`computer-use-macos-apple-events`](../packages/computer-use/computer-use-macos-apple-events) | `computer-use` | — |
| [`computer-use-macos-provider`](../packages/computer-use/computer-use-macos-provider) | `computer-use` | — |
| [`computer-use-router`](../packages/computer-use/computer-use-router) | `computer-use` | — |
| [`computer-use-session`](../packages/computer-use/computer-use-session) | `computer-use` | — |
| [`computer-use-tasks`](../packages/computer-use/computer-use-tasks) | `computer-use` | — |
| [`computer-use-windows`](../packages/computer-use/computer-use-windows) | `computer-use` | — |
| [`computer-use-windows-com`](../packages/computer-use/computer-use-windows-com) | `computer-use` | — |
| [`computer-use-windows-provider`](../packages/computer-use/computer-use-windows-provider) | `computer-use` | — |
| [`document-extract`](../packages/document/document-extract) | `document` | — |
| [`experimental-browser-overlay`](../packages/experimental/browser-overlay) | `experimental` | — |
| [`experimental-webworker-packer`](../packages/experimental/webworker-packer) | `experimental` | — |
| [`client-ui-cordis`](../packages/extensions/ui-cordis) | `extensions` | — |
| [`cordis-client-runner`](../packages/extensions/cordis-client-runner) | `extensions` | — |
| [`host-directory-picker`](../packages/host/directory-picker) | `host` | — |
| [`host-directory-picker-browse`](../packages/host/directory-picker-browse) | `host` | — |
| [`host-directory-picker-native`](../packages/host/directory-picker-native) | `host` | — |
| [`host-webserver`](../packages/host/webserver) | `host` | — |
| [`mail`](../packages/mail/mail) | `mail` | — |
| [`invariants`](../packages/runtime-diagnostics/invariants) | `runtime-diagnostics` | — |
| [`sandbox-windows-acl`](../packages/sandbox/sandbox-windows-acl) | `sandbox` | — |
| [`speaker-diarization`](../packages/speech/speaker-diarization) | `speech` | — |
| [`speaker-diarization-web`](../packages/speech/speaker-diarization-web) | `speech` | — |
| [`text-to-speech`](../packages/speech/text-to-speech) | `speech` | — |
| [`storage`](../packages/storage/storage) | `storage` | — |
| [`win32-process`](../packages/subprocess/win32-process) | `subprocess` | — |
| [`file-sync`](../packages/sync/file-sync) | `sync` | — |
| [`sync`](../packages/sync/sync) | `sync` | — |
| [`sync-vault`](../packages/sync/sync-vault) | `sync` | — |
| [`llm-mock-server`](../packages/test-support/llm-mock-server) | `test-support` | — |
| [`typert-generator`](../packages/typert/generator) | `typert` | — |
| [`typert-protocol`](../packages/typert/protocol) | `typert` | — |
| [`typert-registry`](../packages/typert/registry) | `typert` | — |
| [`subscription-auth`](../packages/llm/subscription-auth) | `llm` | [`llm`](../packages/llm/llm) |
| [`scope`](../packages/core/scope) | `core` | [`invariants`](../packages/runtime-diagnostics/invariants) |
| [`web`](../packages/web/web) | `web` | [`llm`](../packages/llm/llm) |
| [`attachment`](../packages/attachment/attachment) | `attachment` | [`brand`](../packages/util/brand) |
| [`capability`](../packages/capability/capability) | `capability` | [`sync`](../packages/sync/sync) |
| [`computer-use`](../packages/computer-use/computer-use) | `computer-use` | [`brand`](../packages/util/brand) |
| [`computer-use-desktop`](../packages/computer-use/computer-use-desktop) | `computer-use` | [`brand`](../packages/util/brand) |
| [`credentials`](../packages/credentials/credentials) | `credentials` | [`invariants`](../packages/runtime-diagnostics/invariants) |
| [`document-extract-js`](../packages/document/document-extract-js) | `document` | [`document-extract`](../packages/document/document-extract) |
| [`document-extract-ocr`](../packages/document/document-extract-ocr) | `document` | [`document-extract`](../packages/document/document-extract) |
| [`document-extract-office`](../packages/document/document-extract-office) | `document` | [`document-extract`](../packages/document/document-extract) |
| [`e2b`](../packages/e2b/e2b) | `e2b` | [`http-proxy`](../packages/util/http-proxy) |
| [`experimental-code-runtime-python`](../packages/experimental/code-runtime-python) | `experimental` | [`code-runtime`](../packages/code-runtime/code-runtime), [`timeout`](../packages/util/timeout), [`util-values`](../packages/util/values) |
| [`experimental-inspector`](../packages/experimental/inspector) | `experimental` | [`client-modules`](../packages/client/modules), [`host-webserver`](../packages/host/webserver) |
| [`experimental-webworker-runtime`](../packages/experimental/webworker-runtime) | `experimental` | [`client-connection`](../packages/client/connection), [`client-modules`](../packages/client/modules), [`host-webserver`](../packages/host/webserver) |
| [`host-directory-picker-auto`](../packages/host/directory-picker-auto) | `host` | [`client-ui-directory-picker-browse`](../packages/client/ui-directory-picker-browse), [`client-ui-directory-picker-native`](../packages/client/ui-directory-picker-native), [`host-directory-picker-browse`](../packages/host/directory-picker-browse), [`host-directory-picker-native`](../packages/host/directory-picker-native), [`host-webserver`](../packages/host/webserver) |
| [`host-frontend-static`](../packages/host/frontend-static) | `host` | [`client-connection`](../packages/client/connection), [`host-webserver`](../packages/host/webserver) |
| [`lsp`](../packages/lsp/lsp) | `lsp` | [`brand`](../packages/util/brand), [`llm`](../packages/llm/llm) |
| [`api-text-to-speech`](../packages/speech/api-text-to-speech) | `speech` | [`text-to-speech`](../packages/speech/text-to-speech), [`typert-protocol`](../packages/typert/protocol) |
| [`text-to-speech-edge`](../packages/speech/text-to-speech-edge) | `speech` | [`text-to-speech`](../packages/speech/text-to-speech) |
| [`storage-domain`](../packages/storage/storage-domain) | `storage` | [`invariants`](../packages/runtime-diagnostics/invariants), [`storage`](../packages/storage/storage) |
| [`storage-json`](../packages/storage/storage-json) | `storage` | [`storage`](../packages/storage/storage) |
| [`storage-sqlite`](../packages/storage/storage-sqlite) | `storage` | [`storage`](../packages/storage/storage) |
| [`subprocess`](../packages/subprocess/subprocess) | `subprocess` | [`http-proxy`](../packages/util/http-proxy) |
| [`typert-loader`](../packages/typert/loader) | `typert` | [`typert-registry`](../packages/typert/registry) |
| [`vcs`](../packages/vcs/vcs) | `vcs` | [`brand`](../packages/util/brand), [`llm`](../packages/llm/llm) |
| [`session`](../packages/core/session) | `core` | [`scope`](../packages/core/scope) |
| [`system-prompt`](../packages/core/system-prompt) | `core` | [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope) |
| [`skill`](../packages/skill/skill) | `skill` | [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope) |
| [`web-fetch-http`](../packages/web/web-fetch-http) | `web` | [`http-proxy`](../packages/util/http-proxy), [`timeout`](../packages/util/timeout), [`web`](../packages/web/web) |
| [`web-search-exa`](../packages/web/web-search-exa) | `web` | [`launch-environment`](../packages/util/launch-environment), [`web`](../packages/web/web) |
| [`web-search-perplexity`](../packages/web/web-search-perplexity) | `web` | [`launch-environment`](../packages/util/launch-environment), [`web`](../packages/web/web) |
| [`api-remotes`](../packages/api/remotes) | `api` | [`scope`](../packages/core/scope) |
| [`authorization`](../packages/credentials/authorization) | `credentials` | [`credentials`](../packages/credentials/credentials), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm) |
| [`credentials-local`](../packages/credentials/credentials-local) | `credentials` | [`atomic-write`](../packages/util/atomic-write), [`credentials`](../packages/credentials/credentials), [`home-paths`](../packages/util/home-paths), [`launch-environment`](../packages/util/launch-environment) |
| [`subprocess-e2b`](../packages/e2b/subprocess-e2b) | `e2b` | [`e2b`](../packages/e2b/e2b), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout) |
| [`identity-user`](../packages/identity/user) | `identity` | [`credentials`](../packages/credentials/credentials) |
| [`subprocess-local`](../packages/subprocess/subprocess-local) | `subprocess` | [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout) |
| [`sync-yjs`](../packages/sync/sync-yjs) | `sync` | [`credentials`](../packages/credentials/credentials), [`sync`](../packages/sync/sync) |
| [`vcs-git`](../packages/vcs/vcs-git) | `vcs` | [`llm`](../packages/llm/llm), [`subprocess`](../packages/subprocess/subprocess), [`vcs`](../packages/vcs/vcs) |
| [`skill-badge`](../packages/skill/skill-badge) | `skill` | [`skill`](../packages/skill/skill) |
| [`spill`](../packages/spill/spill) | `spill` | [`brand`](../packages/util/brand), [`llm`](../packages/llm/llm), [`session`](../packages/core/session) |
| [`api-sync-controller`](../packages/api/sync-controller) | `api` | [`identity-user`](../packages/identity/user), [`sync`](../packages/sync/sync), [`sync-vault`](../packages/sync/sync-vault), [`typert-protocol`](../packages/typert/protocol) |
| [`app-boot`](../packages/boot/app-boot) | `boot` | [`home-paths`](../packages/util/home-paths), [`launch-environment`](../packages/util/launch-environment), [`system-prompt`](../packages/core/system-prompt) |
| [`code-runtime-worker-thread`](../packages/code-runtime/code-runtime-worker-thread) | `code-runtime` | [`code-runtime`](../packages/code-runtime/code-runtime), [`session`](../packages/core/session), [`timeout`](../packages/util/timeout) |
| [`device`](../packages/device/device) | `device` | [`identity-user`](../packages/identity/user), [`typert-protocol`](../packages/typert/protocol) |
| [`identity-user-aeven`](../packages/identity/user-aeven) | `identity` | [`credentials`](../packages/credentials/credentials), [`host-webserver`](../packages/host/webserver), [`identity-user`](../packages/identity/user) |
| [`persona`](../packages/preset/persona) | `preset` | [`system-prompt`](../packages/core/system-prompt) |
| [`sandbox`](../packages/sandbox/sandbox) | `sandbox` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session) |
| [`session-handoff`](../packages/session/session-handoff) | `session` | [`session`](../packages/core/session) |
| [`session-log-deepseek`](../packages/session/session-log-deepseek) | `session` | [`deepseek-llm-api-extensions`](../packages/llm/deepseek-llm-api-extensions), [`invariants`](../packages/runtime-diagnostics/invariants), [`session`](../packages/core/session) |
| [`session-persistence`](../packages/session/session-persistence) | `session` | [`brand`](../packages/util/brand), [`session`](../packages/core/session), [`timeout`](../packages/util/timeout) |
| [`session-projection`](../packages/session/session-projection) | `session` | [`session`](../packages/core/session) |
| [`settings`](../packages/settings/settings) | `settings` | [`brand`](../packages/util/brand), [`invariants`](../packages/runtime-diagnostics/invariants), [`session`](../packages/core/session) |
| [`subprocess-executor`](../packages/subprocess/subprocess-executor) | `subprocess` | [`subprocess`](../packages/subprocess/subprocess), [`subprocess-local`](../packages/subprocess/subprocess-local) |
| [`session-snapshot`](../packages/test-support/session-snapshot) | `test-support` | [`http-proxy`](../packages/util/http-proxy), [`session`](../packages/core/session) |
| [`agent`](../packages/core/agent) | `core` | [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`system-prompt`](../packages/core/system-prompt), [`typert-protocol`](../packages/typert/protocol) |
| [`fs`](../packages/fs/fs) | `fs` | [`brand`](../packages/util/brand), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`sandbox`](../packages/sandbox/sandbox) |
| [`spill-local`](../packages/spill/spill-local) | `spill` | [`session-persistence`](../packages/session/session-persistence), [`spill`](../packages/spill/spill) |
| [`attachment-local`](../packages/attachment/attachment-local) | `attachment` | [`attachment`](../packages/attachment/attachment), [`home-paths`](../packages/util/home-paths), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence) |
| [`device-local`](../packages/device/device-local) | `device` | [`device`](../packages/device/device) |
| [`motion`](../packages/motion/motion) | `motion` | [`sandbox`](../packages/sandbox/sandbox) |
| [`sandbox-jail`](../packages/sandbox/sandbox-jail) | `sandbox` | [`attachment`](../packages/attachment/attachment), [`sandbox`](../packages/sandbox/sandbox), [`session`](../packages/core/session), [`skill`](../packages/skill/skill), [`subprocess`](../packages/subprocess/subprocess), [`system-prompt`](../packages/core/system-prompt) |
| [`sandbox-local`](../packages/sandbox/sandbox-local) | `sandbox` | [`llm`](../packages/llm/llm), [`sandbox`](../packages/sandbox/sandbox), [`session`](../packages/core/session) |
| [`session-persistence-jsonl`](../packages/session/session-persistence-jsonl) | `session` | [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence) |
| [`session-projection-cache`](../packages/session/session-projection-cache) | `session` | [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`storage-domain`](../packages/storage/storage-domain) |
| [`session-stats`](../packages/session/session-stats) | `session` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection) |
| [`session-turn-outline`](../packages/session/session-turn-outline) | `session` | [`attachment`](../packages/attachment/attachment), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection) |
| [`settings-file`](../packages/settings/settings-file) | `settings` | [`atomic-write`](../packages/util/atomic-write), [`home-paths`](../packages/util/home-paths), [`settings`](../packages/settings/settings) |
| [`settings-sync`](../packages/settings/settings-sync) | `settings` | [`settings`](../packages/settings/settings), [`sync`](../packages/sync/sync) |
| [`shell`](../packages/shell/shell) | `shell` | [`sandbox`](../packages/sandbox/sandbox), [`settings`](../packages/settings/settings), [`subprocess`](../packages/subprocess/subprocess) |
| [`speech-to-text`](../packages/speech/speech-to-text) | `speech` | [`identity-user`](../packages/identity/user), [`settings`](../packages/settings/settings) |
| [`file-sync-syncthing`](../packages/sync/file-sync-syncthing) | `sync` | [`credentials`](../packages/credentials/credentials), [`file-sync`](../packages/sync/file-sync), [`settings`](../packages/settings/settings), [`subprocess`](../packages/subprocess/subprocess), [`sync`](../packages/sync/sync) |
| [`workspace`](../packages/workspace/workspace) | `workspace` | [`invariants`](../packages/runtime-diagnostics/invariants), [`session`](../packages/core/session), [`session-handoff`](../packages/session/session-handoff), [`session-persistence`](../packages/session/session-persistence), [`storage`](../packages/storage/storage), [`storage-domain`](../packages/storage/storage-domain), [`subprocess`](../packages/subprocess/subprocess), [`sync`](../packages/sync/sync), [`typert-protocol`](../packages/typert/protocol) |
| [`llm-deepseek`](../packages/llm/llm-deepseek) | `llm` | [`atomic-write`](../packages/util/atomic-write), [`attachment`](../packages/attachment/attachment), [`credentials`](../packages/credentials/credentials), [`deepseek-llm-api-extensions`](../packages/llm/deepseek-llm-api-extensions), [`fs`](../packages/fs/fs), [`home-paths`](../packages/util/home-paths), [`launch-environment`](../packages/util/launch-environment), [`llm`](../packages/llm/llm), [`settings`](../packages/settings/settings), [`timeout`](../packages/util/timeout) |
| [`llm-pi-ai`](../packages/llm/llm-pi-ai) | `llm` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`authorization`](../packages/credentials/authorization), [`credentials`](../packages/credentials/credentials), [`fs`](../packages/fs/fs), [`identity-user`](../packages/identity/user), [`launch-environment`](../packages/util/launch-environment), [`llm`](../packages/llm/llm), [`settings`](../packages/settings/settings), [`timeout`](../packages/util/timeout) |
| [`llm-retry`](../packages/llm/llm-retry) | `llm` | [`agent`](../packages/core/agent), [`brand`](../packages/util/brand), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`timeout`](../packages/util/timeout) |
| [`agent-default-model`](../packages/core/agent-default-model) | `core` | [`agent`](../packages/core/agent), [`credentials`](../packages/credentials/credentials), [`llm`](../packages/llm/llm), [`settings`](../packages/settings/settings) |
| [`goal`](../packages/goal/goal) | `goal` | [`agent`](../packages/core/agent), [`brand`](../packages/util/brand), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection) |
| [`fs-local`](../packages/fs/fs-local) | `fs` | [`fs`](../packages/fs/fs) |
| [`fs-observation-policy`](../packages/fs/fs-observation-policy) | `fs` | [`agent`](../packages/core/agent), [`fs`](../packages/fs/fs), [`llm`](../packages/llm/llm) |
| [`skill-filesystem`](../packages/skill/skill-filesystem) | `skill` | [`fs`](../packages/fs/fs), [`home-paths`](../packages/util/home-paths), [`skill`](../packages/skill/skill) |
| [`web-search-deepseek`](../packages/web/web-search-deepseek) | `web` | [`agent`](../packages/core/agent), [`credentials`](../packages/credentials/credentials), [`identity-user`](../packages/identity/user), [`launch-environment`](../packages/util/launch-environment), [`session`](../packages/core/session), [`settings`](../packages/settings/settings), [`web`](../packages/web/web) |
| [`hook-protocol`](../packages/hooks/hook-protocol) | `hooks` | [`invariants`](../packages/runtime-diagnostics/invariants), [`session`](../packages/core/session), [`shell`](../packages/shell/shell) |
| [`hosted-app`](../packages/bundle/hosted-app) | `bundle` | [`agent`](../packages/core/agent), [`identity-user`](../packages/identity/user), [`llm`](../packages/llm/llm) |
| [`file-reference`](../packages/context/file-reference) | `context` | [`agent`](../packages/core/agent) |
| [`reply-language`](../packages/context/reply-language) | `context` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection) |
| [`time-context`](../packages/context/time-context) | `context` | [`agent`](../packages/core/agent), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection) |
| [`tmux-context`](../packages/context/tmux-context) | `context` | [`agent`](../packages/core/agent), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`shell`](../packages/shell/shell) |
| [`document-extract-video`](../packages/document/document-extract-video) | `document` | [`document-extract`](../packages/document/document-extract), [`speech-to-text`](../packages/speech/speech-to-text), [`subprocess`](../packages/subprocess/subprocess) |
| [`fs-e2b`](../packages/e2b/fs-e2b) | `e2b` | [`e2b`](../packages/e2b/e2b), [`fs`](../packages/fs/fs) |
| [`turn-review`](../packages/guard/turn-review) | `guard` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`timeout`](../packages/util/timeout) |
| [`host-workspace-files`](../packages/host/workspace-files) | `host` | [`client-connection`](../packages/client/connection), [`host-webserver`](../packages/host/webserver), [`workspace`](../packages/workspace/workspace) |
| [`user-approval`](../packages/interaction/user-approval) | `interaction` | [`agent`](../packages/core/agent), [`brand`](../packages/util/brand), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`system-prompt`](../packages/core/system-prompt) |
| [`user-questions`](../packages/interaction/user-questions) | `interaction` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope) |
| [`jobs`](../packages/jobs/jobs) | `jobs` | [`agent`](../packages/core/agent), [`brand`](../packages/util/brand), [`invariants`](../packages/runtime-diagnostics/invariants), [`session`](../packages/core/session) |
| [`lsp-stdio`](../packages/lsp/lsp-stdio) | `lsp` | [`brand`](../packages/util/brand), [`fs`](../packages/fs/fs), [`llm`](../packages/llm/llm), [`lsp`](../packages/lsp/lsp), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout) |
| [`media`](../packages/media/media) | `media` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`credentials`](../packages/credentials/credentials), [`llm`](../packages/llm/llm) |
| [`memory`](../packages/memory/memory) | `memory` | [`agent`](../packages/core/agent), [`session`](../packages/core/session) |
| [`motion-hyperframes`](../packages/motion/motion-hyperframes) | `motion` | [`motion`](../packages/motion/motion) |
| [`motion-sandbox`](../packages/motion/motion-sandbox) | `motion` | [`fs`](../packages/fs/fs), [`motion`](../packages/motion/motion), [`shell`](../packages/shell/shell) |
| [`session-next-prompt`](../packages/session/session-next-prompt) | `session` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`settings`](../packages/settings/settings), [`timeout`](../packages/util/timeout) |
| [`session-sync`](../packages/session/session-sync) | `session` | [`agent`](../packages/core/agent), [`atomic-write`](../packages/util/atomic-write), [`attachment`](../packages/attachment/attachment), [`home-paths`](../packages/util/home-paths), [`identity-user`](../packages/identity/user), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-handoff`](../packages/session/session-handoff), [`session-persistence`](../packages/session/session-persistence), [`sync`](../packages/sync/sync), [`system-prompt`](../packages/core/system-prompt), [`workspace`](../packages/workspace/workspace) |
| [`session-title`](../packages/session/session-title) | `session` | [`agent`](../packages/core/agent), [`brand`](../packages/util/brand), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection) |
| [`bash-local`](../packages/shell/bash-local) | `shell` | [`settings`](../packages/settings/settings), [`shell`](../packages/shell/shell), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout) |
| [`pwsh-local`](../packages/shell/pwsh-local) | `shell` | [`settings`](../packages/settings/settings), [`shell`](../packages/shell/shell), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout) |
| [`api-speech-to-text`](../packages/speech/api-speech-to-text) | `speech` | [`identity-user`](../packages/identity/user), [`speaker-diarization`](../packages/speech/speaker-diarization), [`speech-to-text`](../packages/speech/speech-to-text), [`typert-protocol`](../packages/typert/protocol) |
| [`speech-to-text-aeven`](../packages/speech/speech-to-text-aeven) | `speech` | [`agent`](../packages/core/agent), [`credentials`](../packages/credentials/credentials), [`identity-user`](../packages/identity/user), [`speech-to-text`](../packages/speech/speech-to-text) |
| [`speech-to-text-whisper`](../packages/speech/speech-to-text-whisper) | `speech` | [`speech-to-text`](../packages/speech/speech-to-text), [`subprocess`](../packages/subprocess/subprocess) |
| [`terminal`](../packages/terminal/terminal) | `terminal` | [`agent`](../packages/core/agent), [`brand`](../packages/util/brand) |
| [`loader-smoke`](../packages/test-support/loader-smoke) | `test-support` | [`agent`](../packages/core/agent), [`http-proxy`](../packages/util/http-proxy), [`llm`](../packages/llm/llm), [`session`](../packages/core/session) |
| [`workflow`](../packages/workflow/workflow) | `workflow` | [`agent`](../packages/core/agent), [`brand`](../packages/util/brand), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`session`](../packages/core/session) |
| [`llm-aeven`](../packages/llm/llm-aeven) | `llm` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`credentials`](../packages/credentials/credentials), [`fs`](../packages/fs/fs), [`identity-user`](../packages/identity/user), [`llm`](../packages/llm/llm), [`llm-deepseek`](../packages/llm/llm-deepseek), [`settings`](../packages/settings/settings), [`timeout`](../packages/util/timeout) |
| [`tools`](../packages/core/tools) | `core` | [`agent`](../packages/core/agent), [`code-runtime`](../packages/code-runtime/code-runtime), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`system-prompt`](../packages/core/system-prompt), [`user-approval`](../packages/interaction/user-approval) |
| [`goal-round-driver`](../packages/goal/goal-round-driver) | `goal` | [`agent`](../packages/core/agent), [`goal`](../packages/goal/goal), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`session`](../packages/core/session) |
| [`headless`](../packages/bundle/headless) | `bundle` | [`agent`](../packages/core/agent), [`agent-default-model`](../packages/core/agent-default-model), [`llm`](../packages/llm/llm), [`session`](../packages/core/session) |
| [`host-account-data`](../packages/host/account-data) | `host` | [`attachment`](../packages/attachment/attachment), [`client-connection`](../packages/client/connection), [`credentials`](../packages/credentials/credentials), [`memory`](../packages/memory/memory), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence) |
| [`jobs-local`](../packages/jobs/jobs-local) | `jobs` | [`agent`](../packages/core/agent), [`jobs`](../packages/jobs/jobs), [`scope`](../packages/core/scope), [`timeout`](../packages/util/timeout) |
| [`media-aeven`](../packages/media/media-aeven) | `media` | [`agent`](../packages/core/agent), [`credentials`](../packages/credentials/credentials), [`identity-user`](../packages/identity/user), [`llm`](../packages/llm/llm), [`media`](../packages/media/media), [`session`](../packages/core/session) |
| [`media-deepinfra`](../packages/media/media-deepinfra) | `media` | [`credentials`](../packages/credentials/credentials), [`media`](../packages/media/media) |
| [`media-openrouter`](../packages/media/media-openrouter) | `media` | [`credentials`](../packages/credentials/credentials), [`media`](../packages/media/media) |
| [`media-pi-ai`](../packages/media/media-pi-ai) | `media` | [`credentials`](../packages/credentials/credentials), [`media`](../packages/media/media) |
| [`memory-memos`](../packages/memory/memory-memos) | `memory` | [`credentials`](../packages/credentials/credentials), [`llm`](../packages/llm/llm), [`memory`](../packages/memory/memory), [`session`](../packages/core/session), [`settings`](../packages/settings/settings), [`sync`](../packages/sync/sync), [`workspace`](../packages/workspace/workspace) |
| [`session-title-llm`](../packages/session/session-title-llm) | `session` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-title`](../packages/session/session-title), [`timeout`](../packages/util/timeout) |
| [`llm-cache-warm`](../packages/llm/llm-cache-warm) | `llm` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools) |
| [`agent-tool-presentation`](../packages/core/agent-tool-presentation) | `core` | [`tools`](../packages/core/tools) |
| [`tool-goal`](../packages/goal/tool-goal) | `goal` | [`agent`](../packages/core/agent), [`goal`](../packages/goal/goal), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`browser-chromium`](../packages/web/browser-chromium) | `web` | [`tools`](../packages/core/tools), [`typert-protocol`](../packages/typert/protocol) |
| [`tool-image-search`](../packages/web/tool-image-search) | `web` | [`attachment`](../packages/attachment/attachment), [`llm`](../packages/llm/llm), [`tools`](../packages/core/tools), [`web`](../packages/web/web) |
| [`tool-web`](../packages/web/tool-web) | `web` | [`document-extract`](../packages/document/document-extract), [`llm`](../packages/llm/llm), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`web`](../packages/web/web) |
| [`spill-policy`](../packages/spill/spill-policy) | `spill` | [`llm`](../packages/llm/llm), [`output-retention`](../packages/util/output-retention), [`session`](../packages/core/session), [`spill`](../packages/spill/spill), [`tools`](../packages/core/tools) |
| [`tool-todo`](../packages/todo/tool-todo) | `todo` | [`agent`](../packages/core/agent), [`invariants`](../packages/runtime-diagnostics/invariants), [`jobs`](../packages/jobs/jobs), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`cordis-host-runner`](../packages/extensions/cordis-host-runner) | `extensions` | [`agent`](../packages/core/agent), [`brand`](../packages/util/brand), [`identity-user`](../packages/identity/user), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`tools`](../packages/core/tools), [`typert-protocol`](../packages/typert/protocol) |
| [`message-feedback`](../packages/feedback/message-feedback) | `feedback` | [`brand`](../packages/util/brand), [`host-account-data`](../packages/host/account-data), [`identity-user`](../packages/identity/user), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`storage-domain`](../packages/storage/storage-domain), [`sync`](../packages/sync/sync), [`typert-protocol`](../packages/typert/protocol) |
| [`repeat-tool-reminder`](../packages/guard/repeat-tool-reminder) | `guard` | [`agent`](../packages/core/agent), [`tools`](../packages/core/tools) |
| [`tool-call-timeout-policy`](../packages/guard/timeout-policy) | `guard` | [`llm`](../packages/llm/llm), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools) |
| [`cloud-meter`](../packages/host/cloud-meter) | `host` | [`agent`](../packages/core/agent), [`credentials`](../packages/credentials/credentials), [`llm-aeven`](../packages/llm/llm-aeven), [`sandbox-jail`](../packages/sandbox/sandbox-jail) |
| [`tool-ask-user`](../packages/interaction/tool-ask-user) | `interaction` | [`agent`](../packages/core/agent), [`tools`](../packages/core/tools), [`user-questions`](../packages/interaction/user-questions) |
| [`tool-desktop-handoff`](../packages/interaction/tool-desktop-handoff) | `interaction` | [`agent`](../packages/core/agent), [`scope`](../packages/core/scope), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools) |
| [`tool-location`](../packages/interaction/tool-location) | `interaction` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools) |
| [`tool-jobs`](../packages/jobs/tool-jobs) | `jobs` | [`agent`](../packages/core/agent), [`jobs`](../packages/jobs/jobs), [`llm`](../packages/llm/llm), [`output-retention`](../packages/util/output-retention), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`mcp-client`](../packages/mcp/mcp-client) | `mcp` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools) |
| [`memory-invariants`](../packages/memory/memory-invariants) | `memory` | [`host-account-data`](../packages/host/account-data), [`sync`](../packages/sync/sync) |
| [`tool-memory`](../packages/memory/tool-memory) | `memory` | [`agent`](../packages/core/agent), [`memory`](../packages/memory/memory), [`tools`](../packages/core/tools) |
| [`agent-presets`](../packages/preset/agent-presets) | `preset` | [`agent`](../packages/core/agent), [`atomic-write`](../packages/util/atomic-write), [`home-paths`](../packages/util/home-paths), [`invariants`](../packages/runtime-diagnostics/invariants), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`settings`](../packages/settings/settings), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`typert-protocol`](../packages/typert/protocol) |
| [`personalization`](../packages/preset/personalization) | `preset` | [`agent`](../packages/core/agent), [`host-account-data`](../packages/host/account-data), [`identity-user`](../packages/identity/user), [`scope`](../packages/core/scope), [`sync`](../packages/sync/sync), [`system-prompt`](../packages/core/system-prompt), [`typert-protocol`](../packages/typert/protocol) |
| [`tool-elevation`](../packages/sandbox/tool-elevation) | `sandbox` | [`llm`](../packages/llm/llm), [`subprocess`](../packages/subprocess/subprocess), [`tools`](../packages/core/tools), [`user-approval`](../packages/interaction/user-approval) |
| [`schedule`](../packages/schedule/schedule) | `schedule` | [`agent`](../packages/core/agent), [`brand`](../packages/util/brand), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`tools`](../packages/core/tools) |
| [`session-checkpoint-policy`](../packages/session/session-checkpoint-policy) | `session` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`tools`](../packages/core/tools) |
| [`session-title-all-prompts-llm`](../packages/session/session-title-all-prompts-llm) | `session` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-title`](../packages/session/session-title), [`session-title-llm`](../packages/session/session-title-llm) |
| [`session-title-first-prompt-llm`](../packages/session/session-title-first-prompt-llm) | `session` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-title`](../packages/session/session-title), [`session-title-llm`](../packages/session/session-title-llm) |
| [`working-directory`](../packages/session/working-directory) | `session` | [`agent`](../packages/core/agent), [`host-account-data`](../packages/host/account-data), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`session-turn-outline`](../packages/session/session-turn-outline), [`system-prompt`](../packages/core/system-prompt), [`workspace`](../packages/workspace/workspace) |
| [`shell-env`](../packages/shell/shell-env) | `shell` | [`home-paths`](../packages/util/home-paths), [`session-persistence`](../packages/session/session-persistence), [`shell`](../packages/shell/shell), [`tools`](../packages/core/tools) |
| [`tool-read-aloud`](../packages/speech/tool-read-aloud) | `speech` | [`tools`](../packages/core/tools) |
| [`tool-terminal`](../packages/terminal/tool-terminal) | `terminal` | [`agent`](../packages/core/agent), [`jobs`](../packages/jobs/jobs), [`llm`](../packages/llm/llm), [`output-retention`](../packages/util/output-retention), [`system-prompt`](../packages/core/system-prompt), [`terminal`](../packages/terminal/terminal), [`tools`](../packages/core/tools) |
| [`agent-loop-testkit`](../packages/test-support/agent-loop-testkit) | `test-support` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`tool-workflow`](../packages/workflow/tool-workflow) | `workflow` | [`agent`](../packages/core/agent), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`workflow`](../packages/workflow/workflow) |
| [`plugin-package-inventory-deepseek`](../packages/llm/plugin-package-inventory-deepseek) | `llm` | [`agent`](../packages/core/agent), [`agent-presets`](../packages/preset/agent-presets), [`deepseek-llm-api-extensions`](../packages/llm/deepseek-llm-api-extensions), [`session`](../packages/core/session) |
| [`agent-loop`](../packages/core/agent-loop) | `core` | [`agent`](../packages/core/agent), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`settings`](../packages/settings/settings), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`tool-search`](../packages/core/tool-search) | `core` | [`agent`](../packages/core/agent), [`code-runtime`](../packages/code-runtime/code-runtime), [`llm`](../packages/llm/llm), [`mcp-client`](../packages/mcp/mcp-client), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`tool-fs-search`](../packages/fs/tool-fs-search) | `fs` | [`llm`](../packages/llm/llm), [`output-retention`](../packages/util/output-retention), [`session`](../packages/core/session), [`spill`](../packages/spill/spill), [`subprocess`](../packages/subprocess/subprocess), [`system-prompt`](../packages/core/system-prompt), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`tool-skill`](../packages/skill/tool-skill) | `skill` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`skill`](../packages/skill/skill), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`hooks-codex`](../packages/hooks/hooks-codex) | `hooks` | [`agent`](../packages/core/agent), [`hook-protocol`](../packages/hooks/hook-protocol), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`session-query`](../packages/session-query/session-query) | `session-query` | [`brand`](../packages/util/brand), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`session-projection-cache`](../packages/session/session-projection-cache), [`session-title`](../packages/session/session-title), [`tool-todo`](../packages/todo/tool-todo) |
| [`api-settings-controller`](../packages/api/settings-controller) | `api` | [`agent-presets`](../packages/preset/agent-presets), [`credentials`](../packages/credentials/credentials), [`identity-user`](../packages/identity/user), [`native-command`](../packages/util/native-command), [`session`](../packages/core/session), [`settings`](../packages/settings/settings), [`typert-protocol`](../packages/typert/protocol) |
| [`api-terminal-controller`](../packages/api/terminal-controller) | `api` | [`scope`](../packages/core/scope), [`working-directory`](../packages/session/working-directory) |
| [`web-app`](../packages/bundle/web-app) | `bundle` | [`shell-env`](../packages/shell/shell-env), [`system-prompt`](../packages/core/system-prompt) |
| [`tool-capability`](../packages/capability/tool-capability) | `capability` | [`agent`](../packages/core/agent), [`capability`](../packages/capability/capability), [`llm`](../packages/llm/llm), [`llm-retry`](../packages/llm/llm-retry), [`memory`](../packages/memory/memory), [`message-feedback`](../packages/feedback/message-feedback), [`session`](../packages/core/session), [`sync`](../packages/sync/sync), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`agent-instructions`](../packages/context/agent-instructions) | `context` | [`agent`](../packages/core/agent), [`fs`](../packages/fs/fs), [`home-paths`](../packages/util/home-paths), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`file-reference-local`](../packages/context/file-reference-local) | `context` | [`agent`](../packages/core/agent), [`file-reference`](../packages/context/file-reference), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`project-context`](../packages/context/project-context) | `context` | [`agent`](../packages/core/agent), [`fs`](../packages/fs/fs), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`working-directory`](../packages/session/working-directory), [`workspace`](../packages/workspace/workspace) |
| [`tool-cordis`](../packages/extensions/tool-cordis) | `extensions` | [`agent`](../packages/core/agent), [`cordis-host-runner`](../packages/extensions/cordis-host-runner), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`bash-edit-guard`](../packages/guard/bash-edit-guard) | `guard` | [`agent`](../packages/core/agent), [`session`](../packages/core/session), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`host-plugin-inventory`](../packages/host/plugin-inventory) | `host` | [`agent-presets`](../packages/preset/agent-presets), [`brand`](../packages/util/brand), [`typert-protocol`](../packages/typert/protocol) |
| [`tool-lsp`](../packages/lsp/tool-lsp) | `lsp` | [`llm`](../packages/llm/llm), [`lsp`](../packages/lsp/lsp), [`system-prompt`](../packages/core/system-prompt), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`tool-mail`](../packages/mail/tool-mail) | `mail` | [`agent`](../packages/core/agent), [`mail`](../packages/mail/mail), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`memory-context`](../packages/memory/memory-context) | `memory` | [`agent`](../packages/core/agent), [`goal`](../packages/goal/goal), [`llm`](../packages/llm/llm), [`llm-retry`](../packages/llm/llm-retry), [`memory`](../packages/memory/memory), [`message-feedback`](../packages/feedback/message-feedback), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`settings`](../packages/settings/settings), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`workspace`](../packages/workspace/workspace) |
| [`sandbox-policy`](../packages/sandbox/sandbox-policy) | `sandbox` | [`agent`](../packages/core/agent), [`invariants`](../packages/runtime-diagnostics/invariants), [`sandbox`](../packages/sandbox/sandbox), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`system-prompt`](../packages/core/system-prompt), [`working-directory`](../packages/session/working-directory), [`workspace`](../packages/workspace/workspace) |
| [`tool-working-directory`](../packages/session/tool-working-directory) | `session` | [`session`](../packages/core/session), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`worktrees`](../packages/session/worktrees) | `session` | [`agent`](../packages/core/agent), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`subprocess`](../packages/subprocess/subprocess), [`system-prompt`](../packages/core/system-prompt), [`working-directory`](../packages/session/working-directory) |
| [`tool-bash-persistent`](../packages/shell/tool-bash-persistent) | `shell` | [`agent`](../packages/core/agent), [`terminal`](../packages/terminal/terminal), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`tool-pwsh-persistent`](../packages/shell/tool-pwsh-persistent) | `shell` | [`agent`](../packages/core/agent), [`terminal`](../packages/terminal/terminal), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`aeven-folder-sync`](../packages/sync/aeven-folder-sync) | `sync` | [`agent`](../packages/core/agent), [`file-sync`](../packages/sync/file-sync), [`host-account-data`](../packages/host/account-data), [`session-persistence`](../packages/session/session-persistence), [`sync`](../packages/sync/sync), [`system-prompt`](../packages/core/system-prompt), [`working-directory`](../packages/session/working-directory), [`workspace`](../packages/workspace/workspace) |
| [`tool-vcs`](../packages/vcs/tool-vcs) | `vcs` | [`tools`](../packages/core/tools), [`vcs`](../packages/vcs/vcs), [`working-directory`](../packages/session/working-directory) |
| [`llm-antigravity`](../packages/llm/llm-antigravity) | `llm` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`identity-user`](../packages/identity/user), [`llm`](../packages/llm/llm), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools), [`user-approval`](../packages/interaction/user-approval), [`working-directory`](../packages/session/working-directory) |
| [`fs-sandbox`](../packages/fs/fs-sandbox) | `fs` | [`fs`](../packages/fs/fs), [`fs-local`](../packages/fs/fs-local), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy) |
| [`tool-fs`](../packages/fs/tool-fs) | `fs` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`fs`](../packages/fs/fs), [`llm`](../packages/llm/llm), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`skill`](../packages/skill/skill), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`user-approval`](../packages/interaction/user-approval), [`working-directory`](../packages/session/working-directory) |
| [`tool-str-replace-editor`](../packages/fs/tool-str-replace-editor) | `fs` | [`fs`](../packages/fs/fs), [`output-retention`](../packages/util/output-retention), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`tools`](../packages/core/tools) |
| [`subagent`](../packages/subagent/subagent) | `subagent` | [`agent`](../packages/core/agent), [`agent-presets`](../packages/preset/agent-presets), [`attachment`](../packages/attachment/attachment), [`identity-user`](../packages/identity/user), [`invariants`](../packages/runtime-diagnostics/invariants), [`jobs`](../packages/jobs/jobs), [`llm`](../packages/llm/llm), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-handoff`](../packages/session/session-handoff), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`session-projection-cache`](../packages/session/session-projection-cache), [`session-query`](../packages/session-query/session-query), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`typert-protocol`](../packages/typert/protocol), [`user-approval`](../packages/interaction/user-approval), [`util-time`](../packages/util/time), [`working-directory`](../packages/session/working-directory), [`worktrees`](../packages/session/worktrees) |
| [`tool-browser`](../packages/web/tool-browser) | `web` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`browser-chromium`](../packages/web/browser-chromium), [`llm`](../packages/llm/llm), [`mcp-client`](../packages/mcp/mcp-client), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`scope`](../packages/core/scope), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools), [`user-approval`](../packages/interaction/user-approval), [`user-questions`](../packages/interaction/user-questions) |
| [`session-query-sqlite`](../packages/session-query/session-query-sqlite) | `session-query` | [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-query`](../packages/session-query/session-query), [`settings`](../packages/settings/settings) |
| [`tool-session-query`](../packages/session-query/tool-session-query) | `session-query` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`session-query`](../packages/session-query/session-query), [`system-prompt`](../packages/core/system-prompt), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools) |
| [`api-workspace-controller`](../packages/api/workspace-controller) | `api` | [`aeven-folder-sync`](../packages/sync/aeven-folder-sync), [`api-gateway`](../packages/api/gateway), [`client-connection`](../packages/client/connection), [`host-directory-picker`](../packages/host/directory-picker), [`identity-user`](../packages/identity/user), [`session`](../packages/core/session), [`settings`](../packages/settings/settings), [`storage-domain`](../packages/storage/storage-domain), [`typert-protocol`](../packages/typert/protocol), [`workspace`](../packages/workspace/workspace) |
| [`api-workspace-files`](../packages/api/workspace-files) | `api` | [`aeven-folder-sync`](../packages/sync/aeven-folder-sync), [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`brand`](../packages/util/brand), [`client-connection`](../packages/client/connection), [`fs`](../packages/fs/fs), [`identity-user`](../packages/identity/user), [`llm`](../packages/llm/llm), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`session-query`](../packages/session-query/session-query), [`session-turn-outline`](../packages/session/session-turn-outline), [`typert-protocol`](../packages/typert/protocol), [`working-directory`](../packages/session/working-directory), [`workspace`](../packages/workspace/workspace) |
| [`tool-call-access-policy`](../packages/guard/access-policy) | `guard` | [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`tools`](../packages/core/tools) |
| [`commands`](../packages/interaction/commands) | `interaction` | [`agent`](../packages/core/agent), [`agent-presets`](../packages/preset/agent-presets), [`attachment`](../packages/attachment/attachment), [`brand`](../packages/util/brand), [`identity-user`](../packages/identity/user), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-query`](../packages/session-query/session-query), [`typert-protocol`](../packages/typert/protocol) |
| [`api-memory-manager`](../packages/memory/api-memory-manager) | `memory` | [`identity-user`](../packages/identity/user), [`memory`](../packages/memory/memory), [`memory-invariants`](../packages/memory/memory-invariants), [`session`](../packages/core/session), [`session-query`](../packages/session-query/session-query), [`typert-protocol`](../packages/typert/protocol) |
| [`tool-worktrees`](../packages/session/tool-worktrees) | `session` | [`tools`](../packages/core/tools), [`worktrees`](../packages/session/worktrees) |
| [`bash-sandbox`](../packages/shell/bash-sandbox) | `shell` | [`bash-local`](../packages/shell/bash-local), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`shell`](../packages/shell/shell) |
| [`pwsh-sandbox`](../packages/shell/pwsh-sandbox) | `shell` | [`pwsh-local`](../packages/shell/pwsh-local), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`shell`](../packages/shell/shell) |
| [`tool-pwsh`](../packages/shell/tool-pwsh) | `shell` | [`agent`](../packages/core/agent), [`jobs`](../packages/jobs/jobs), [`llm`](../packages/llm/llm), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`shell`](../packages/shell/shell), [`shell-env`](../packages/shell/shell-env), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`user-approval`](../packages/interaction/user-approval), [`working-directory`](../packages/session/working-directory) |
| [`recordings`](../packages/speech/recordings) | `speech` | [`aeven-folder-sync`](../packages/sync/aeven-folder-sync), [`host-account-data`](../packages/host/account-data), [`sync`](../packages/sync/sync) |
| [`mac-export`](../packages/sync/mac-export) | `sync` | [`aeven-folder-sync`](../packages/sync/aeven-folder-sync), [`agent-presets`](../packages/preset/agent-presets), [`file-sync`](../packages/sync/file-sync), [`session-handoff`](../packages/session/session-handoff), [`settings`](../packages/settings/settings), [`sync`](../packages/sync/sync), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`terminal-bash`](../packages/terminal/terminal-bash) | `terminal` | [`agent`](../packages/core/agent), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`subprocess`](../packages/subprocess/subprocess), [`terminal`](../packages/terminal/terminal) |
| [`subagent-acp`](../packages/subagent/subagent-acp) | `subagent` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout), [`working-directory`](../packages/session/working-directory) |
| [`subagent-claude-code`](../packages/subagent/subagent-claude-code) | `subagent` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout), [`working-directory`](../packages/session/working-directory) |
| [`subagent-codex`](../packages/subagent/subagent-codex) | `subagent` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout), [`working-directory`](../packages/session/working-directory) |
| [`subagent-in-process-driver`](../packages/subagent/subagent-in-process-driver) | `subagent` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`tool-subagent`](../packages/subagent/tool-subagent) | `subagent` | [`agent`](../packages/core/agent), [`invariants`](../packages/runtime-diagnostics/invariants), [`jobs`](../packages/jobs/jobs), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`settings`](../packages/settings/settings), [`subagent`](../packages/subagent/subagent), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`tool-subagent-control`](../packages/subagent/tool-subagent-control) | `subagent` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`tools`](../packages/core/tools) |
| [`plan-mode`](../packages/plan/plan-mode) | `plan` | [`agent`](../packages/core/agent), [`commands`](../packages/interaction/commands), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`user-questions`](../packages/interaction/user-questions) |
| [`hooks-claude-code`](../packages/hooks/hooks-claude-code) | `hooks` | [`agent`](../packages/core/agent), [`hook-protocol`](../packages/hooks/hook-protocol), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`subagent`](../packages/subagent/subagent), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`api-session-controller`](../packages/api/session-controller) | `api` | [`agent`](../packages/core/agent), [`agent-default-model`](../packages/core/agent-default-model), [`agent-presets`](../packages/preset/agent-presets), [`api-gateway`](../packages/api/gateway), [`attachment`](../packages/attachment/attachment), [`client-connection`](../packages/client/connection), [`commands`](../packages/interaction/commands), [`credentials`](../packages/credentials/credentials), [`document-extract`](../packages/document/document-extract), [`file-reference`](../packages/context/file-reference), [`fs`](../packages/fs/fs), [`goal`](../packages/goal/goal), [`host-webserver`](../packages/host/webserver), [`identity-user`](../packages/identity/user), [`jobs`](../packages/jobs/jobs), [`llm`](../packages/llm/llm), [`native-command`](../packages/util/native-command), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-handoff`](../packages/session/session-handoff), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`session-projection-cache`](../packages/session/session-projection-cache), [`session-query`](../packages/session-query/session-query), [`session-title`](../packages/session/session-title), [`skill`](../packages/skill/skill), [`storage-domain`](../packages/storage/storage-domain), [`subagent`](../packages/subagent/subagent), [`typert-protocol`](../packages/typert/protocol), [`typert-registry`](../packages/typert/registry), [`user-approval`](../packages/interaction/user-approval), [`user-questions`](../packages/interaction/user-questions), [`util-time`](../packages/util/time), [`util-workspace-path`](../packages/util/workspace-path), [`working-directory`](../packages/session/working-directory), [`workspace`](../packages/workspace/workspace) |
| [`compaction`](../packages/compaction/compaction) | `compaction` | [`brand`](../packages/util/brand), [`commands`](../packages/interaction/commands), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`session`](../packages/core/session) |
| [`command-feedback`](../packages/feedback/command-feedback) | `feedback` | [`commands`](../packages/interaction/commands), [`session`](../packages/core/session) |
| [`permission-presets`](../packages/interaction/permission-presets) | `interaction` | [`agent`](../packages/core/agent), [`commands`](../packages/interaction/commands), [`invariants`](../packages/runtime-diagnostics/invariants), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`settings`](../packages/settings/settings), [`shell`](../packages/shell/shell), [`user-approval`](../packages/interaction/user-approval) |
| [`tool-media`](../packages/media/tool-media) | `media` | [`attachment`](../packages/attachment/attachment), [`commands`](../packages/interaction/commands), [`fs`](../packages/fs/fs), [`media`](../packages/media/media), [`settings`](../packages/settings/settings), [`tools`](../packages/core/tools), [`user-questions`](../packages/interaction/user-questions), [`working-directory`](../packages/session/working-directory) |
| [`sdk-protocol`](../packages/sdk/protocol) | `sdk` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent) |
| [`tool-recordings`](../packages/speech/tool-recordings) | `speech` | [`agent`](../packages/core/agent), [`recordings`](../packages/speech/recordings), [`tools`](../packages/core/tools) |
| [`agent-team`](../packages/team/agent-team) | `team` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`subagent`](../packages/subagent/subagent) |
| [`tool-ralph`](../packages/workflow/tool-ralph) | `workflow` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`subagent`](../packages/subagent/subagent), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`workflow`](../packages/workflow/workflow) |
| [`workflow-worker-thread`](../packages/workflow/workflow-worker-thread) | `workflow` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`tools`](../packages/core/tools), [`workflow`](../packages/workflow/workflow) |
| [`workspace-file-sync`](../packages/workspace/workspace-file-sync) | `workspace` | [`agent`](../packages/core/agent), [`api-workspace-files`](../packages/api/workspace-files), [`file-sync`](../packages/sync/file-sync), [`fs`](../packages/fs/fs), [`sandbox`](../packages/sandbox/sandbox), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`subprocess`](../packages/subprocess/subprocess), [`sync`](../packages/sync/sync), [`sync-vault`](../packages/sync/sync-vault), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory), [`workspace`](../packages/workspace/workspace) |
| [`workspace-git-sync`](../packages/workspace/workspace-git-sync) | `workspace` | [`agent`](../packages/core/agent), [`api-workspace-files`](../packages/api/workspace-files), [`file-sync`](../packages/sync/file-sync), [`sandbox`](../packages/sandbox/sandbox), [`session`](../packages/core/session), [`session-handoff`](../packages/session/session-handoff), [`shell`](../packages/shell/shell), [`subprocess`](../packages/subprocess/subprocess), [`sync`](../packages/sync/sync), [`sync-vault`](../packages/sync/sync-vault), [`workspace`](../packages/workspace/workspace) |
| [`llm-claude-code`](../packages/llm/llm-claude-code) | `llm` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`identity-user`](../packages/identity/user), [`llm`](../packages/llm/llm), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`subagent-claude-code`](../packages/subagent/subagent-claude-code), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools), [`user-approval`](../packages/interaction/user-approval), [`working-directory`](../packages/session/working-directory) |
| [`token-meter`](../packages/llm/token-meter) | `llm` | [`compaction`](../packages/compaction/compaction), [`llm`](../packages/llm/llm), [`llm-cache-warm`](../packages/llm/llm-cache-warm), [`llm-retry`](../packages/llm/llm-retry), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection) |
| [`automations`](../packages/core/automations) | `core` | [`agent`](../packages/core/agent), [`agent-default-model`](../packages/core/agent-default-model), [`agent-presets`](../packages/preset/agent-presets), [`brand`](../packages/util/brand), [`client-connection`](../packages/client/connection), [`identity-user`](../packages/identity/user), [`llm`](../packages/llm/llm), [`mail`](../packages/mail/mail), [`memory`](../packages/memory/memory), [`permission-presets`](../packages/interaction/permission-presets), [`session`](../packages/core/session), [`session-handoff`](../packages/session/session-handoff), [`session-title`](../packages/session/session-title), [`storage-domain`](../packages/storage/storage-domain), [`sync`](../packages/sync/sync), [`tools`](../packages/core/tools), [`user-approval`](../packages/interaction/user-approval), [`workspace`](../packages/workspace/workspace) |
| [`command-goal`](../packages/goal/command-goal) | `goal` | [`api-session-controller`](../packages/api/session-controller), [`commands`](../packages/interaction/commands), [`goal`](../packages/goal/goal), [`llm`](../packages/llm/llm), [`permission-presets`](../packages/interaction/permission-presets) |
| [`subagent-fork-in-process`](../packages/subagent/subagent-fork-in-process) | `subagent` | [`agent`](../packages/core/agent), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`subagent-in-process-driver`](../packages/subagent/subagent-in-process-driver) |
| [`subagent-spawn-in-process`](../packages/subagent/subagent-spawn-in-process) | `subagent` | [`subagent`](../packages/subagent/subagent), [`subagent-in-process-driver`](../packages/subagent/subagent-in-process-driver) |
| [`command-compact`](../packages/compaction/command-compact) | `compaction` | [`commands`](../packages/interaction/commands), [`compaction`](../packages/compaction/compaction) |
| [`session-reference`](../packages/context/session-reference) | `context` | [`agent`](../packages/core/agent), [`compaction`](../packages/compaction/compaction), [`identity-user`](../packages/identity/user), [`llm`](../packages/llm/llm), [`output-retention`](../packages/util/output-retention), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`session-projection-cache`](../packages/session/session-projection-cache), [`session-query`](../packages/session-query/session-query), [`session-title`](../packages/session/session-title), [`typert-protocol`](../packages/typert/protocol) |
| [`host-project-offer`](../packages/host/project-offer) | `host` | [`aeven-folder-sync`](../packages/sync/aeven-folder-sync), [`agent`](../packages/core/agent), [`api-session-controller`](../packages/api/session-controller), [`attachment`](../packages/attachment/attachment), [`brand`](../packages/util/brand), [`credentials`](../packages/credentials/credentials), [`file-sync`](../packages/sync/file-sync), [`home-paths`](../packages/util/home-paths), [`identity-user`](../packages/identity/user), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-title`](../packages/session/session-title), [`sync`](../packages/sync/sync), [`sync-vault`](../packages/sync/sync-vault), [`typert-protocol`](../packages/typert/protocol), [`workspace`](../packages/workspace/workspace) |
| [`api-motion`](../packages/motion/api-motion) | `motion` | [`api-session-controller`](../packages/api/session-controller), [`attachment`](../packages/attachment/attachment), [`brand`](../packages/util/brand), [`client-connection`](../packages/client/connection), [`llm`](../packages/llm/llm), [`motion`](../packages/motion/motion), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`tool-motion`](../packages/motion/tool-motion) | `motion` | [`attachment`](../packages/attachment/attachment), [`fs`](../packages/fs/fs), [`motion`](../packages/motion/motion), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`skill`](../packages/skill/skill), [`tool-media`](../packages/media/tool-media), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`sdk-client`](../packages/sdk/client) | `sdk` | [`llm`](../packages/llm/llm), [`sdk-protocol`](../packages/sdk/protocol), [`session`](../packages/core/session) |
| [`sdk-jsonrpc-server`](../packages/sdk/server) | `sdk` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`llm`](../packages/llm/llm), [`llm-deepseek`](../packages/llm/llm-deepseek), [`scope`](../packages/core/scope), [`sdk-protocol`](../packages/sdk/protocol), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent) |
| [`tool-agent-team`](../packages/team/tool-agent-team) | `team` | [`agent`](../packages/core/agent), [`agent-team`](../packages/team/agent-team), [`session`](../packages/core/session), [`tools`](../packages/core/tools) |
| [`client-test-runtime`](../packages/test-support/client-runtime) | `test-support` | [`api-session-controller`](../packages/api/session-controller), [`api-workspace-controller`](../packages/api/workspace-controller), [`attachment`](../packages/attachment/attachment), [`client-connection`](../packages/client/connection), [`client-store`](../packages/client/store), [`client-ui-chat`](../packages/client/ui-chat), [`client-ui-conversation`](../packages/client/ui-conversation), [`client-ui-renderer`](../packages/client/ui-renderer), [`client-ui-session`](../packages/client/ui-session), [`client-ui-settings`](../packages/client/ui-settings), [`client-ui-slots`](../packages/client/ui-slots), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`typert-protocol`](../packages/typert/protocol) |
| [`llm-replay`](../packages/test-support/llm-replay) | `test-support` | [`compaction`](../packages/compaction/compaction), [`deepseek-llm-api-extensions`](../packages/llm/deepseek-llm-api-extensions), [`llm`](../packages/llm/llm), [`session`](../packages/core/session) |
| [`webhook`](../packages/webhook/webhook) | `webhook` | [`agent`](../packages/core/agent), [`agent-default-model`](../packages/core/agent-default-model), [`agent-presets`](../packages/preset/agent-presets), [`invariants`](../packages/runtime-diagnostics/invariants), [`llm`](../packages/llm/llm), [`permission-presets`](../packages/interaction/permission-presets), [`session`](../packages/core/session), [`session-title`](../packages/session/session-title), [`workspace`](../packages/workspace/workspace) |
| [`subagent-avn-sdk`](../packages/subagent/subagent-avn-sdk) | `subagent` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`sdk-client`](../packages/sdk/client), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`subprocess`](../packages/subprocess/subprocess), [`working-directory`](../packages/session/working-directory) |
| [`acp`](../packages/acp/acp) | `acp` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`llm`](../packages/llm/llm), [`mcp-client`](../packages/mcp/mcp-client), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`token-meter`](../packages/llm/token-meter), [`user-approval`](../packages/interaction/user-approval) |
| [`compaction-tool-result-pruner`](../packages/compaction/compaction-tool-result-pruner) | `compaction` | [`compaction`](../packages/compaction/compaction), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`token-meter`](../packages/llm/token-meter) |
| [`host-account-integrations`](../packages/host/account-integrations) | `host` | [`agent`](../packages/core/agent), [`agent-presets`](../packages/preset/agent-presets), [`automations`](../packages/core/automations), [`credentials`](../packages/credentials/credentials), [`host-account-data`](../packages/host/account-data), [`host-webserver`](../packages/host/webserver), [`identity-user`](../packages/identity/user), [`mail`](../packages/mail/mail), [`mcp-client`](../packages/mcp/mcp-client), [`sandbox-jail`](../packages/sandbox/sandbox-jail), [`skill`](../packages/skill/skill), [`skill-catalog`](../packages/skill/skill-catalog), [`storage-domain`](../packages/storage/storage-domain), [`sync`](../packages/sync/sync), [`tools`](../packages/core/tools), [`typert-protocol`](../packages/typert/protocol), [`workspace`](../packages/workspace/workspace) |
| [`host-app-preview`](../packages/host/app-preview) | `host` | [`aeven-folder-sync`](../packages/sync/aeven-folder-sync), [`agent`](../packages/core/agent), [`api-session-controller`](../packages/api/session-controller), [`api-workspace-files`](../packages/api/workspace-files), [`automations`](../packages/core/automations), [`brand`](../packages/util/brand), [`client-connection`](../packages/client/connection), [`credentials`](../packages/credentials/credentials), [`device`](../packages/device/device), [`file-sync`](../packages/sync/file-sync), [`fs`](../packages/fs/fs), [`host-webserver`](../packages/host/webserver), [`identity-user`](../packages/identity/user), [`native-command`](../packages/util/native-command), [`sandbox`](../packages/sandbox/sandbox), [`session`](../packages/core/session), [`session-handoff`](../packages/session/session-handoff), [`session-persistence`](../packages/session/session-persistence), [`subprocess`](../packages/subprocess/subprocess), [`sync`](../packages/sync/sync), [`tools`](../packages/core/tools), [`user-approval`](../packages/interaction/user-approval), [`working-directory`](../packages/session/working-directory) |
| [`push-notify`](../packages/host/push-notify) | `host` | [`agent`](../packages/core/agent), [`automations`](../packages/core/automations), [`credentials`](../packages/credentials/credentials), [`session`](../packages/core/session), [`session-title`](../packages/session/session-title), [`tool-location`](../packages/interaction/tool-location), [`user-approval`](../packages/interaction/user-approval), [`user-questions`](../packages/interaction/user-questions) |
| [`webhook-github`](../packages/webhook/webhook-github) | `webhook` | [`credentials`](../packages/credentials/credentials), [`host-webserver`](../packages/host/webserver), [`session`](../packages/core/session), [`webhook`](../packages/webhook/webhook) |
| [`compaction-basic`](../packages/compaction/compaction-basic) | `compaction` | [`agent`](../packages/core/agent), [`commands`](../packages/interaction/commands), [`compaction`](../packages/compaction/compaction), [`compaction-tool-result-pruner`](../packages/compaction/compaction-tool-result-pruner), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`token-meter`](../packages/llm/token-meter) |
| [`tool-device`](../packages/device/tool-device) | `device` | [`attachment`](../packages/attachment/attachment), [`device`](../packages/device/device), [`host-app-preview`](../packages/host/app-preview), [`llm`](../packages/llm/llm), [`tools`](../packages/core/tools), [`user-questions`](../packages/interaction/user-questions) |
| [`host-artifact-previews`](../packages/host/artifact-previews) | `host` | [`api-workspace-files`](../packages/api/workspace-files), [`attachment`](../packages/attachment/attachment), [`brand`](../packages/util/brand), [`client-connection`](../packages/client/connection), [`file-sync`](../packages/sync/file-sync), [`fs`](../packages/fs/fs), [`host-app-preview`](../packages/host/app-preview), [`identity-user`](../packages/identity/user), [`motion-hyperframes`](../packages/motion/motion-hyperframes), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`sync`](../packages/sync/sync), [`timeout`](../packages/util/timeout) |
| [`tool-bash`](../packages/shell/tool-bash) | `shell` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`fs`](../packages/fs/fs), [`host-app-preview`](../packages/host/app-preview), [`jobs`](../packages/jobs/jobs), [`llm`](../packages/llm/llm), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`shell`](../packages/shell/shell), [`shell-env`](../packages/shell/shell-env), [`skill`](../packages/skill/skill), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`user-approval`](../packages/interaction/user-approval), [`working-directory`](../packages/session/working-directory) |
| [`host-artifacts`](../packages/host/artifacts) | `host` | [`aeven-folder-sync`](../packages/sync/aeven-folder-sync), [`api-session-controller`](../packages/api/session-controller), [`api-workspace-files`](../packages/api/workspace-files), [`attachment`](../packages/attachment/attachment), [`brand`](../packages/util/brand), [`document-extract`](../packages/document/document-extract), [`fs`](../packages/fs/fs), [`host-app-preview`](../packages/host/app-preview), [`host-artifact-previews`](../packages/host/artifact-previews), [`identity-user`](../packages/identity/user), [`session`](../packages/core/session), [`session-handoff`](../packages/session/session-handoff), [`session-persistence`](../packages/session/session-persistence), [`session-query`](../packages/session-query/session-query), [`session-turn-outline`](../packages/session/session-turn-outline), [`tools`](../packages/core/tools), [`typert-protocol`](../packages/typert/protocol), [`working-directory`](../packages/session/working-directory) |
| [`host-message-share`](../packages/host/message-share) | `host` | [`api-workspace-files`](../packages/api/workspace-files), [`attachment`](../packages/attachment/attachment), [`brand`](../packages/util/brand), [`credentials`](../packages/credentials/credentials), [`fs`](../packages/fs/fs), [`host-app-preview`](../packages/host/app-preview), [`host-artifact-previews`](../packages/host/artifact-previews), [`identity-user`](../packages/identity/user), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`settings`](../packages/settings/settings), [`typert-protocol`](../packages/typert/protocol), [`workspace`](../packages/workspace/workspace) |
