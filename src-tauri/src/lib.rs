mod capture;
mod core;
mod db;
mod editor;
mod lab;
mod library;
mod llm;
mod mixer;
mod motion;
mod projects;
mod scheduler;
mod track;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            core::app_bootstrap,
            core::settings_save,
            core::system_doctor,
            core::open_launcher,
            core::open_folder,
            core::clear_cache,
            llm::llm_test,
            llm::clip_ai_title,
            llm::clips_ai_score,
            llm::post_ai_caption,
            projects::project_list,
            projects::project_get,
            projects::project_probe,
            projects::project_create,
            projects::project_reanalyze,
            projects::project_cancel,
            projects::project_update,
            projects::project_delete,
            projects::clip_set_review,
            projects::clip_delete,
            projects::media_import,
            projects::media_bin_create,
            projects::media_delete,
            projects::project_transcribe_narration,
            projects::live_start,
            projects::live_clip,
            projects::live_finish,
            projects::live_end,
            library::lib_roots_list,
            library::lib_root_add,
            library::lib_root_remove,
            library::lib_rescan,
            library::lib_add_files,
            library::lib_list,
            library::lib_tags_set,
            library::lib_set_rating,
            library::lib_delete_items,
            library::lib_relink,
            library::lib_materialize_to_project,
            library::online_search,
            library::online_save_to_library,
            editor::editor_load,
            editor::editor_save,
            editor::editor_render,
            editor::editor_render_cancel,
            editor::editor_waveform,
            motion::motion_list_packs,
            track::track_run,
            track::track_cancel,
            track::track_list,
            track::track_get,
            track::track_delete,
            mixer::mixer_preview,
            capture::capture_save,
            lab::lab_sample,
            lab::lab_labels_list,
            lab::lab_label_save,
            lab::lab_label_delete,
            lab::lab_report,
            scheduler::account_list,
            scheduler::account_add,
            scheduler::account_remove,
            scheduler::post_list,
            scheduler::post_create,
            scheduler::post_delete,
            scheduler::post_run,
            scheduler::yt_auth,
        ])
        .setup(|app| {
            let _ = db::init_tables(app.handle());
            // Nada sobrevive ao fechamento do app: libera projetos presos em "baixando/analisando".
            if let Ok(conn) = db::open_db(app.handle()) {
                let _ = conn.execute(
                    "UPDATE projects SET status = 'error', error = 'Interrompido: o app foi fechado durante o processo.'
                     WHERE status IN ('downloading', 'analyzing', 'rendering')",
                    [],
                );
            }
            library::allow_library_scopes(app.handle());
            // Agendador: a cada 60 s verifica posts cujo horário chegou.
            {
                let handle = app.handle().clone();
                std::thread::spawn(move || loop {
                    std::thread::sleep(std::time::Duration::from_secs(60));
                    let h = handle.clone();
                    let _ = tauri::async_runtime::block_on(scheduler::run_due(h));
                });
            }
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.set_focus();
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("erro ao executar Dash Clipper");
}
