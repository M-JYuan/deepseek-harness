/** Pet strings in the same locale order as the desktop shell. */
const translations = {
  petShow: ['Show desktop pet', '显示桌面宠物', 'ペットを表示', 'Mostrar mascota', 'Afficher le compagnon', 'Haustier anzeigen', 'Показать питомца', 'Exibir mascote'],
  petHide: ['Hide desktop pet', '隐藏桌面宠物', 'ペットを隠す', 'Ocultar mascota', 'Masquer le compagnon', 'Haustier ausblenden', 'Скрыть питомца', 'Ocultar mascote'],
  petSettings: ['Pet settings', '桌宠设置', 'ペット設定', 'Ajustes de mascota', 'Réglages du compagnon', 'Haustiereinstellungen', 'Настройки питомца', 'Configurar mascote'],
  petThrough: ['Click through', '整窗穿透', 'クリック透過', 'Clic a través', 'Clic traversant', 'Klicks durchlassen', 'Пропускать клики', 'Ignorar cliques'],
  petFeed: ['Give a berry', '喂一颗草莓', 'いちごをあげる', 'Dar una fresa', 'Donner une fraise', 'Erdbeere geben', 'Угостить клубникой', 'Dar um morango'],
  petStroke: ['Pat head', '摸摸头', '頭をなでる', 'Acariciar', 'Caresser', 'Streicheln', 'Погладить', 'Fazer carinho'],
  petAsk: ['Quick draft', '快捷提问', '質問を下書き', 'Borrador', 'Brouillon', 'Kurzfrage', 'Быстрый вопрос', 'Pergunta rápida'],
  petDraft: ['Open in composer', '放入主窗口草稿', '入力欄に移す', 'Abrir en el editor', 'Ouvrir dans la saisie', 'Als Entwurf öffnen', 'Открыть черновик', 'Abrir como rascunho'],
  petBubble: ['Status bubble', '状态气泡', '状態の吹き出し', 'Burbuja de estado', 'Bulle d’état', 'Statusblase', 'Статус', 'Balão de status'],
  petSize: ['Size', '大小', 'サイズ', 'Tamaño', 'Taille', 'Größe', 'Размер', 'Tamanho'],
  petOpacity: ['Opacity', '气泡不透明度', '不透明度', 'Opacidad', 'Opacité', 'Deckkraft', 'Непрозрачность', 'Opacidade'],
  petWalk: ['Movement', '活动模式', '移動', 'Movimiento', 'Mouvement', 'Bewegung', 'Движение', 'Movimento'],
  petOff: ['Stay', '原地待命', 'その場で', 'Quedarse', 'Sur place', 'Bleiben', 'На месте', 'Parado'],
  petWander: ['Wander', '随心散步', '散歩', 'Pasear', 'Flâner', 'Spazieren', 'Гулять', 'Passear'],
  petFollow: ['Follow pointer', '追着鼠标跑', 'マウスを追う', 'Seguir el cursor', 'Suivre le curseur', 'Maus folgen', 'За курсором', 'Seguir o cursor'],
  petGaze: ['Watch pointer', '眼神跟随鼠标', '視線追従', 'Mirar el cursor', 'Suivre du regard', 'Maus ansehen', 'Следить глазами', 'Olhar o cursor'],
  petAlerts: ['Notifications', '系统通知', '通知', 'Notificaciones', 'Notifications', 'Hinweise', 'Уведомления', 'Notificações'],
  petSound: ['Alert sound', '提示音', '通知音', 'Sonido', 'Son', 'Ton', 'Звук', 'Som'],
  petLove: ['Bond', '亲密度', 'なかよし度', 'Cariño', 'Affinité', 'Bindung', 'Дружба', 'Afeto'],
  petReset: ['Reset position', '重置位置', '位置を戻す', 'Centrar', 'Replacer', 'Zurücksetzen', 'Сброс позиции', 'Reposicionar'],
  petDirectory: ['Pet folder…', '选择宠物目录…', 'ペットの場所…', 'Carpeta…', 'Dossier…', 'Ordner…', 'Папка…', 'Pasta…'],
  petDefault: ['Default folder', '默认目录', '既定の場所', 'Predeterminada', 'Par défaut', 'Standardordner', 'По умолчанию', 'Pasta padrão'],
  petLoadError: ['Cannot load pet. Check the folder.', '无法加载宠物，请检查目录和图集', 'ペットを読み込めません', 'No se pudo cargar', 'Chargement impossible', 'Laden fehlgeschlagen', 'Ошибка загрузки', 'Erro ao carregar'],
  petSaveError: ['Settings not saved', '设置未能保存', '設定を保存できません', 'No se guardó', 'Enregistrement impossible', 'Nicht gespeichert', 'Не сохранено', 'Não foi salvo'],
  petSession: ['Session', '会话', 'セッション', 'Sesión', 'Session', 'Sitzung', 'Сеанс', 'Sessão'],
  petChild: ['Subagent', '子智能体', 'サブエージェント', 'Subagente', 'Sous-agent', 'Unteragent', 'Субагент', 'Subagente'],
  petScheduled: ['Scheduled tasks', '定时任务', '定期タスク', 'Tareas programadas', 'Tâches planifiées', 'Geplante Aufgaben', 'Задачи по расписанию', 'Tarefas agendadas'],
  petBlocked: ['Waiting for you', '需要你确认一下', '確認をお願いします', 'Esperando tu respuesta', 'En attente de réponse', 'Warte auf dich', 'Жду ответа', 'Aguardando você'],
  petWorking: ['Working…', '正在处理…', '作業中…', 'Trabajando…', 'En cours…', 'In Arbeit…', 'В работе…', 'Em andamento…'],
  petError: ['Task failed', '任务出错了', 'タスク失敗', 'Error en la tarea', 'Échec de la tâche', 'Aufgabe fehlgeschlagen', 'Ошибка задачи', 'A tarefa falhou'],
  petDone: ['Ready to review', '完成啦，来看看吧', '完了しました', 'Todo listo', 'C’est prêt', 'Fertig', 'Готово', 'Pronto'],
  petHi: ['Hello there!', '在呢，戳戳我～', 'やっほー！', '¡Hola!', 'Coucou !', 'Hallo!', 'Привет!', 'Oi!'],
  petHappy: ['More pats, please!', '再摸摸我的耳朵！', 'もっとなでて！', '¡Más mimos!', 'Encore !', 'Noch mal!', 'Ещё!', 'Mais carinho!'],
  petEar: ['Hehe, my ears tickle!', '嘿嘿，耳朵痒痒的～', 'えへへ、耳がくすぐったい！', '¡Jeje, me hacen cosquillas las orejas!', 'Héhé, mes oreilles chatouillent !', 'Hihi, meine Ohren kitzeln!', 'Хи-хи, ушки щекотно!', 'Hehe, faz cócegas nas orelhas!'],
  petBelly: ['Haha, that tickles!', '哈哈，肚子好痒呀！', 'あはは、くすぐったいよ！', '¡Jaja, qué cosquillas!', 'Haha, ça chatouille !', 'Haha, das kitzelt!', 'Ха-ха, щекотно!', 'Haha, faz cócegas!'],
  petTail: ['Hey, my fluffy tail!', '呀，别抓我的大尾巴～', 'わっ、しっぽはダメだよ！', '¡Oye, mi cola esponjosa!', 'Hé, ma queue touffue !', 'Hey, mein flauschiger Schwanz!', 'Эй, мой пушистый хвостик!', 'Ei, minha cauda fofinha!'],
  petYum: ['Sweet and juicy!', '好甜的草莓！', 'おいしい！', '¡Qué rico!', 'Délicieux !', 'Lecker!', 'Вкусно!', 'Que delícia!'],
  petPrevious: ['Previous', '上一个', '前へ', 'Anterior', 'Précédent', 'Zurück', 'Назад', 'Anterior'],
  petNext: ['Next', '下一个', '次へ', 'Siguiente', 'Suivant', 'Weiter', 'Вперёд', 'Próximo'],
  petWayland: ['Drag the handle to move on Wayland', 'Wayland 下可拖动手柄移动', 'ハンドルをドラッグして移動', 'Arrastra el asa para mover', 'Déplacer par la poignée', 'Am Griff verschieben', 'Перетащите за ручку', 'Arraste pela alça'],
} satisfies Record<string, [string, string, string, string, string, string, string, string]>

/** @param index - Locale in desktop dictionary order. @returns Localized pet controls and speech. */
export function petStrings(index: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7) {
  const pairs = Object.entries(translations).map(([key, values]) => [key, values[index]])
  return Object.fromEntries(pairs) as Record<keyof typeof translations, string>
}

/** Map semantic status to a desktop dictionary entry. */
export const petStatusKeys = {
  blocked: 'petBlocked', working: 'petWorking', done: 'petDone', error: 'petError', idle: 'petHi',
} as const
