"""报价单与汇报验收共用的计价规则，对应 Excel ROUND(..., 2)。"""
from decimal import Decimal, ROUND_HALF_UP


def _round2(value):
    return float(value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def billed_quantity(quantity, factor=1):
    return _round2(Decimal(str(quantity)) * Decimal(str(factor)))


def line_amount(quantity, waste, price):
    # quantity 是实际写入工作簿的数值，验收时不能再次舍入掩盖改动。
    return _round2(Decimal(str(quantity)) * (1 + Decimal(str(waste))) * Decimal(str(price)))


def fee_amount(subtotal, rate):
    return _round2(Decimal(str(subtotal)) * Decimal(str(rate)))


def amount_sum(values):
    return _round2(sum((Decimal(str(value)) for value in values), Decimal(0)))
