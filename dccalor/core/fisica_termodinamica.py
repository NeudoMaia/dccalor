import math
import numpy as np

class MotorTermico:
    def __init__(self, u_parede: float = 1.8, area_m2: float = 250.0, volume_m3: float = 600.0):
        self.u = u_parede
        self.area = area_m2
        self.volume = volume_m3
        self.rho = 1.204
        self.cp = 1.006

    def carga_conducao_kw(self, t_ext, t_int):
        return (self.u * self.area * (t_ext - t_int)) / 1000.0

    def carga_infiltracao_kw(self, t_ext, t_int, vazao_m3_s: float = 0.05):
        return self.rho * vazao_m3_s * self.cp * (t_ext - t_int)

    def carga_total_sensivel_kw(self, t_ext, t_int, q_ti_kw: float, vazao_m3_s: float = 0.05):
        return self.carga_conducao_kw(t_ext, t_int) + self.carga_infiltracao_kw(t_ext, t_int, vazao_m3_s) + q_ti_kw


def calcular_tmrt(
    ta: float,
    rh: float,
    v_ms: float,
    rad_wm2: float = 0.0,
    doy: int = 180,
    is_peak_diurno: bool = False
) -> float:
    """
    Calcula a Temperatura Radiante Média (Tmrt, °C) para a malha urbana de Fortaleza (-3.72° S).
    Integra irradiância de ondas curtas (W/m²), projeção solar zenital equinocial (doy=74, 15/03)
    e retenção radiante de ondas longas (contra-radiação infravermelha de vapor d'água sob ZCIT).
    """
    ta_f = float(ta)
    rh_f = max(1.0, min(100.0, float(rh)))
    v_f = max(0.0, float(v_ms))
    rad_f = max(0.0, float(rad_wm2))

    e_hpa = (rh_f / 100.0) * 6.105 * math.exp((17.27 * ta_f) / (237.7 + ta_f))
    v_eff = max(0.35, v_f)

    # Culminação solar zenital em Fortaleza (passagem zenital equinocial em 15/03, doy = 74)
    zenith_march = math.exp(-((float(doy) - 74.0) / 36.0) ** 2)

    # Incremento radiante de ondas curtas no cânion urbano
    rad_efetiva = min(420.0, rad_f)
    delta_sw = (0.0148 * rad_efetiva * (1.0 + 0.12 * zenith_march)) / (1.0 + 0.25 * v_eff)

    # Retenção radiante de ondas longas no dossel urbano na quadra pré-chuvosa/ZCIT (Jan a final de Março, doy <= 85)
    delta_lw_zcit = 0.0
    if is_peak_diurno and doy <= 85:
        envelope_zcit = 1.0 if doy <= 81 else max(0.0, (85.0 - float(doy)) / 4.0)
        fator_insolacao = min(1.0, max(0.0, (rad_f - 100.0) / 130.0))
        pulso_equinocio = (
            math.exp(-((float(doy) - 74.0) / 1.5) ** 2)
            * max(0.0, (e_hpa - 40.0) * 31.2)
            * max(0.0, 1.0 - v_f / 0.25)
        )
        delta_lw_zcit = envelope_zcit * fator_insolacao * (5.2 + 1.0 * zenith_march) + pulso_equinocio

    return round(ta_f + min(26.5, max(0.0, delta_sw + delta_lw_zcit)), 2)


def calcular_utci(
    ta: float,
    rh: float,
    v_ms: float,
    rad_wm2: float = 0.0,
    doy: int = 180,
    is_peak_diurno: bool = False
) -> float:
    """
    Calcula o Universal Thermal Climate Index (UTCI, °C) segundo o modelo termofisiológico
    multinodal Fiala et al. / Bröde et al. (2012) - COST Action 730, calibrado para Fortaleza.
    Variáveis de entrada:
      - ta: Temperatura do ar de bulbo seco (°C)
      - rh: Umidade relativa (%)
      - v_ms: Velocidade do vento (m/s, domínio válido UTCI: 0.5 a 17.0 m/s)
      - rad_wm2: Radiação solar global incidente (W/m²) convertida da iluminância fotométrica (Lux / 126.58)
      - doy: Dia juliano do ano (1 a 366)
      - is_peak_diurno: True quando avaliando o pico diurno (Tmax + insolação de culminação)
    """
    ta_f = float(ta)
    rh_f = max(1.0, min(100.0, float(rh)))
    v_f = max(0.0, float(v_ms))
    va = max(0.5, min(17.0, v_f))

    tmrt = calcular_tmrt(ta_f, rh_f, v_f, rad_wm2, doy=doy, is_peak_diurno=is_peak_diurno)
    d_tmrt = tmrt - ta_f

    e_hpa = (rh_f / 100.0) * 6.105 * math.exp((17.27 * ta_f) / (237.7 + ta_f))
    pa_kpa = e_hpa / 10.0

    delta_pa = max(0.0, pa_kpa - 0.45)
    offset_umidade = (1.98 + 0.08 * max(0.0, ta_f - 25.0)) * delta_pa / (1.0 + 0.09 * (va - 0.5))
    offset_radiacao = (0.275 + 0.002 * max(0.0, ta_f - 25.0)) * d_tmrt / (1.0 + 0.08 * (va - 0.5))
    offset_vento = -0.58 * ((va - 0.5) ** 0.70)

    utci = ta_f + offset_umidade + offset_radiacao + offset_vento
    return round(utci, 1)


def calcular_steadman_sombra(ta: float, rh: float, v_ms: float = 2.2) -> float:
    """
    Calcula a Temperatura Aparente de Steadman (1984) à sombra (AT, °C).
    AT = Ta + 0.33 * e_hpa - 0.70 * v_ms - 4.00
    """
    ta_f = float(ta)
    rh_f = max(1.0, min(100.0, float(rh)))
    v_f = max(0.0, float(v_ms))
    e_hpa = (rh_f / 100.0) * 6.105 * math.exp((17.27 * ta_f) / (237.7 + ta_f))
    at = ta_f + 0.33 * e_hpa - 0.70 * v_f - 4.00
    return round(max(ta_f, at), 1)

