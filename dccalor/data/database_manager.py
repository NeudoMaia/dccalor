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
                    entalpia_ar REAL,
                    vpd REAL,
                    temp_orvalho REAL,
                    sensacao_termica REAL,
                    PRIMARY KEY (timestamp, estacao_id)
                )
            """)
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
                    limite_inferior_ic95 REAL,
                    limite_superior_ic95 REAL,
                    erro_absoluto_d1 REAL,
                    erro_absoluto_d2 REAL,
                    confianca_pct REAL,
                    dentro_parametro_confiabilidade INTEGER
                )
            """)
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
        with sqlite3.connect(self.db_path) as conn:
            df.to_sql("fato_telemetria", conn, if_exists="replace", index=True)

    def salvar_predicoes_comparativo(self, df_pred: pd.DataFrame):
        with sqlite3.connect(self.db_path) as conn:
            df_pred.to_sql("fato_predicoes_2dias", conn, if_exists="replace", index=False)

    def registrar_auditoria(self, registro: dict):
        with sqlite3.connect(self.db_path) as conn:
            df_log = pd.DataFrame([registro])
            df_log.to_sql("log_auditoria_ashrae", conn, if_exists="append", index=False)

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
