"""Låtsas-torch för testerna: bara det som arbetsskriptet och låtsas-Chatterbox använder."""
last_seed = None


class _Cuda:
    @staticmethod
    def is_available():
        return False

    @staticmethod
    def get_device_name(_i):
        return "Ingen"

    @staticmethod
    def manual_seed_all(_s):
        pass


class _Mps:
    @staticmethod
    def is_available():
        return False


class _Backends:
    mps = _Mps()


cuda = _Cuda()
backends = _Backends()


def manual_seed(seed):
    global last_seed
    last_seed = seed


class Tensor:
    def __init__(self, array):
        self._a = array

    def squeeze(self):
        return Tensor(self._a.squeeze())

    def detach(self):
        return self

    def cpu(self):
        return self

    def numpy(self):
        return self._a
