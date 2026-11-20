"""Base Options Adapter Interface."""

from __future__ import annotations

from abc import ABC, abstractmethod
from app.market_data.options.models import NormalizedOptionsChain


class BaseOptionsAdapter(ABC):
    """Abstract interface for genuine options chain data providers."""

    @abstractmethod
    async def fetch_chain(
        self,
        underlying: str,
        expiry: str | None = None,
        spot_price: float | None = None,
    ) -> NormalizedOptionsChain:
        """Fetch and normalize real options chain for the specified underlying and expiration."""
        raise NotImplementedError
