<template>
  <span class="animated-ellipsis" aria-hidden="true">...</span>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .animated-ellipsis {
    display: inline-block;
    animation: animated-ellipsis 1.2s steps(1, end) infinite;
  }
}

@keyframes animated-ellipsis {
  0% {
    clip-path: inset(0 66.6667% 0 0);
  }
  33.3333% {
    clip-path: inset(0 33.3333% 0 0);
  }
  66.6667%,
  100% {
    clip-path: inset(0);
  }
}
</style>
