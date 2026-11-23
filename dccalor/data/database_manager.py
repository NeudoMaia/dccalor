import sqlite3
import pandas as pd
import os

class DatabaseManager:
    def __init__(self, db_path: str = "dccalor_banco.db"):
        self.db_path = db_path
        self._init_db()

    def _init_db(self):
        with sqlite3.connect(self.db_path) as conn:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS fato_telemetria (
                    timestamp TEXT,
                    estacao_id TEXT DEFAULT '9169',
                    estacao_nome TEXT DEFAULT 'Messejana',
                    temperatura REAL,
                    umidade REAL,
                    vento_ms REAL DEFAULT 0.0,
                    radiacao_wm2 REAL DEFAULT 0.0,
                    entalpia_ar REAL,
                    vpd REAL,
                    temp_orvalho REAL,
                    tmrt REAL,
                    utci REAL,
                    idt_steadman REAL,
                    sensacao_termica REAL,
                    qc_flag_inmet INTEGER DEFAULT 0,
                    PRIMARY KEY (timestamp, estacao_id)
                )
            """)
            # Garantir migração não-destrutiva de colunas novas em fato_telemetria
            cur = conn.execute("PRAGMA table_info(fato_telemetria)")
            cols_existentes = {row[1] for row in cur.fetchall()}
            novas_colunas = [
                ("vento_ms", "REAL DEFAULT 0.0"),
                ("radiacao_wm2", "REAL DEFAULT 0.0"),
                ("tmrt", "REAL"),
                ("utci", "REAL"),
                ("idt_steadman", "REAL"),
                ("qc_flag_inmet", "INTEGER DEFAULT 0"),
            ]
            for col_name, col_type in novas_colunas:
                if col_name not in cols_existentes:
                    conn.execute(f"ALTER TABLE fato_telemetria ADD COLUMN {col_name} {col_type}")

            conn.execute("""
                CREATE TABLE IF NOT EXISTS fato_diario_estacoes (
                    data TEXT,
                    estacao_id TEXT,
                    estacao_nome TEXT,
                    bairro_principal TEXT,
                    temp_media REAL,
                    temp_maxima REAL,
                    temp_minima REAL,
                    umidade_media REAL,
                    vento_medio_ms REAL,
                    rajada_max_ms REAL,
                    radiacao_lux REAL,
                    radiacao_wm2 REAL,
                    precipitacao_mm REAL,
                    pressao_hpa REAL,
                    tmrt_media REAL,
                    tmrt_maxima REAL,
                    utci_medio REAL,
                    utci_maximo REAL,
                    utci_minimo REAL,
                    idt_steadman_medio REAL,
                    idt_steadman_maximo REAL,
                    idt_steadman_minimo REAL,
                    nivel_alerta TEXT,
                    qc_flag_inmet INTEGER DEFAULT 0,
                    PRIMARY KEY (data, estacao_id)
                )
            """)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_fato_diario_data ON fato_diario_estacoes(data)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_fato_diario_estacao ON fato_diario_estacoes(estacao_id)")

            conn.execute("""
                CREATE TABLE IF NOT EXISTS fato_predicoes_2dias (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    data_referencia TEXT,
                    estacao_id TEXT,
                    estacao_nome TEXT,
                    tipo_registro TEXT,
                    horizonte_dias INTEGER,
                    temp_observada_real REAL,
                    temp_predita_d1 REAL,
                    temp_predita_d2 REAL,
                    idt_observado_real REAL,
                    idt_predito_d1 REAL,
                    idt_predito_d2 REAL,
                    utci_observado_real REAL,
                    utci_predito_d1 REAL,
                    utci_predito_d2 REAL,
                    limite_inferior_ic95 REAL,
                    limite_superior_ic95 REAL,
                    erro_absoluto_d1 REAL,
                    erro_absoluto_d2 REAL,
                    confianca_pct REAL,
                    dentro_parametro_confiabilidade INTEGER,
                    UNIQUE(data_referencia, estacao_id, tipo_registro)
                )
            """)
            cur_pred = conn.execute("PRAGMA table_info(fato_predicoes_2dias)")
            cols_pred = {row[1] for row in cur_pred.fetchall()}
            for col_name in ("utci_observado_real", "utci_predito_d1", "utci_predito_d2"):
                if col_name not in cols_pred:
                    conn.execute(f"ALTER TABLE fato_predicoes_2dias ADD COLUMN {col_name} REAL")

            conn.execute("""
                CREATE TABLE IF NOT EXISTS log_auditoria_ashrae (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    timestamp TEXT,
                    modelo TEXT DEFAULT 'Holt_2Dias_e_GreyBox',
                    estacao_id TEXT DEFAULT 'REDE_COMPLETA',
                    acuracia_pct REAL,
                    mae REAL,
                    rmse REAL,
                    cv_rmse REAL,
                    nmbe REAL,
                    r2 REAL,
                    taxa_conformidade_pct REAL,
                    status TEXT
                )
            """)

    def salvar_dados(self, df: pd.DataFrame):
        """Persiste registros de telemetria de forma incremental (UPSERT não-destrutivo)."""
        df_copy = df.copy()
        if df_copy.index.name == "timestamp" or "timestamp" not in df_copy.columns:
            df_copy = df_copy.reset_index()
        cols = [
            "timestamp", "estacao_id", "estacao_nome", "temperatura", "umidade",
            "vento_ms", "radiacao_wm2", "entalpia_ar", "vpd", "temp_orvalho",
            "tmrt", "utci", "idt_steadman", "sensacao_termica", "qc_flag_inmet"
        ]
        for c in cols:
            if c not in df_copy.columns:
                df_copy[c] = None
        records = df_copy[cols].to_dict(orient="records")
        with sqlite3.connect(self.db_path) as conn:
            conn.executemany("""
                INSERT OR REPLACE INTO fato_telemetria (
                    timestamp, estacao_id, estacao_nome, temperatura, umidade,
                    vento_ms, radiacao_wm2, entalpia_ar, vpd, temp_orvalho,
                    tmrt, utci, idt_steadman, sensacao_termica, qc_flag_inmet
                ) VALUES (
                    :timestamp, :estacao_id, :estacao_nome, :temperatura, :umidade,
                    :vento_ms, :radiacao_wm2, :entalpia_ar, :vpd, :temp_orvalho,
                    :tmrt, :utci, :idt_steadman, :sensacao_termica, :qc_flag_inmet
                )
            """, records)

    def salvar_diario_estacoes(self, registros: list[dict]):
        """Persiste o histórico diário das estações (desde Set/2025) usando INSERT OR REPLACE."""
        with sqlite3.connect(self.db_path) as conn:
            conn.executemany("""
                INSERT OR REPLACE INTO fato_diario_estacoes (
                    data, estacao_id, estacao_nome, bairro_principal,
                    temp_media, temp_maxima, temp_minima, umidade_media,
                    vento_medio_ms, rajada_max_ms, radiacao_lux, radiacao_wm2,
                    precipitacao_mm, pressao_hpa, tmrt_media, tmrt_maxima,
                    utci_medio, utci_maximo, utci_minimo,
                    idt_steadman_medio, idt_steadman_maximo, idt_steadman_minimo,
                    nivel_alerta, qc_flag_inmet
                ) VALUES (
                    :data, :estacao_id, :estacao_nome, :bairro_principal,
                    :temp_media, :temp_maxima, :temp_minima, :umidade_media,
                    :vento_medio_ms, :rajada_max_ms, :radiacao_lux, :radiacao_wm2,
                    :precipitacao_mm, :pressao_hpa, :tmrt_media, :tmrt_maxima,
                    :utci_medio, :utci_maximo, :utci_minimo,
                    :idt_steadman_medio, :idt_steadman_maximo, :idt_steadman_minimo,
                    :nivel_alerta, :qc_flag_inmet
                )
            """, registros)

    def salvar_predicoes_comparativo(self, df_pred: pd.DataFrame):
        with sqlite3.connect(self.db_path) as conn:
            df_pred.to_sql("fato_predicoes_2dias", conn, if_exists="replace", index=False)

    def registrar_auditoria(self, registro: dict):
        with sqlite3.connect(self.db_path) as conn:
            df_log = pd.DataFrame([registro])
            df_log.to_sql("log_auditoria_ashrae", conn, if_exists="append", index=False)

    def consultar_historico_diario(self, data_inicio: str = "2025-09-01", data_fim: str = "2026-12-31", estacao_id: str | None = None) -> pd.DataFrame:
        with sqlite3.connect(self.db_path) as conn:
            if estacao_id:
                return pd.read_sql_query(
                    "SELECT * FROM fato_diario_estacoes WHERE estacao_id = ? AND data BETWEEN ? AND ? ORDER BY data ASC",
                    conn,
                    params=(estacao_id, data_inicio, data_fim)
                )
            return pd.read_sql_query(
                "SELECT * FROM fato_diario_estacoes WHERE data BETWEEN ? AND ? ORDER BY data ASC, estacao_id ASC",
                conn,
                params=(data_inicio, data_fim)
            )

    def consultar_comparativo_predito_vs_real(self, estacao_id: str | None = None) -> pd.DataFrame:
        with sqlite3.connect(self.db_path) as conn:
            if estacao_id:
                return pd.read_sql_query(
                    "SELECT * FROM fato_predicoes_2dias WHERE estacao_id = ? ORDER BY data_referencia ASC",
                    conn,
                    params=(estacao_id,)
                )
            return pd.read_sql_query(
                "SELECT * FROM fato_predicoes_2dias ORDER BY estacao_id, data_referencia ASC",
                conn
            )
