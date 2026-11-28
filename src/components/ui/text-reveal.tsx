"use client";

import {
  AnimatePresence,
  motion,
  type Transition,
  type Variants,
} from "motion/react";
import type React from "react";
import { useEffect, useMemo, useRef } from "react";
import { cn } from "@/lib/utils";

export type TextRevealPreset =
  | "blur"
  | "fade-in-blur"
  | "scale"
  | "fade"
  | "slide";
export type TextRevealPer = "word" | "char" | "line";

export type TextRevealProps = {
  children: string;
  per?: TextRevealPer;
  as?: keyof React.JSX.IntrinsicElements;
  variants?: { container?: Variants; item?: Variants };
  className?: string;
  preset?: TextRevealPreset;
  delay?: number;
  speedReveal?: number;
  speedSegment?: number;
  trigger?: boolean;
  immediate?: boolean;
  onAnimationComplete?: () => void;
  onAnimationStart?: () => void;
  segmentWrapperClassName?: string;
  containerTransition?: Transition;
  segmentTransition?: Transition;
  style?: React.CSSProperties;
};

const defaultStaggerTimes: Record<TextRevealPer, number> = {
  char: 0.03,
  line: 0.1,
  word: 0.05,
};

const SMOOTH_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

const defaultContainerVariants: Variants = {
  exit: {
    transition: { staggerChildren: 0.04, staggerDirection: -1 },
  },
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.05 },
  },
};

const defaultItemVariants: Variants = {
  exit: { opacity: 0 },
  hidden: { opacity: 0 },
  visible: { opacity: 1 },
};

const presetVariants: Record<
  TextRevealPreset,
  { container: Variants; item: Variants }
> = {
  blur: {
    container: defaultContainerVariants,
    item: {
      exit: { filter: "blur(12px)", opacity: 0 },
      hidden: { filter: "blur(12px)", opacity: 0 },
      visible: { filter: "blur(0px)", opacity: 1 },
    },
  },
  fade: {
    container: defaultContainerVariants,
    item: {
      exit: { opacity: 0 },
      hidden: { opacity: 0 },
      visible: { opacity: 1 },
    },
  },
  "fade-in-blur": {
    container: defaultContainerVariants,
    item: {
      exit: { filter: "blur(12px)", opacity: 0, y: 16 },
      hidden: { filter: "blur(12px)", opacity: 0, y: 16 },
      visible: { filter: "blur(0px)", opacity: 1, y: 0 },
    },
  },
  scale: {
    container: defaultContainerVariants,
    item: {
      exit: { opacity: 0, scale: 0 },
      hidden: { opacity: 0, scale: 0 },
      visible: { opacity: 1, scale: 1 },
    },
  },
  slide: {
    container: defaultContainerVariants,
    item: {
      exit: { opacity: 0, y: 20 },
      hidden: { opacity: 0, y: 20 },
      visible: { opacity: 1, y: 0 },
    },
  },
};

function splitText(text: string, per: TextRevealPer) {
  if (per === "line") return text.split("\n");
  return text.split(/(\s+)/).filter((part) => part.length > 0);
}

function SegmentItem({
  segment,
  variants,
  per,
  wrapperClassName,
  itemDelay,
  itemDuration,
  segmentTransition,
  forceSelfAnimate,
}: {
  segment: string;
  variants: Variants;
  per: TextRevealPer;
  wrapperClassName?: string;
  itemDelay: number;
  itemDuration: number;
  segmentTransition?: Transition;
  forceSelfAnimate?: boolean;
}) {
  const isWhitespace = per !== "line" && /^\s+$/.test(segment);

  if (isWhitespace) {
    return <span className="whitespace-pre-wrap">{segment}</span>;
  }

  const perItemVariants: Variants = {
    ...variants,
    visible: {
      ...(variants.visible as object),
      transition: {
        duration: itemDuration,
        ease: SMOOTH_EASE,
        delay: itemDelay,
        ...segmentTransition,
      },
    },
  };

  const animProps = forceSelfAnimate
    ? { initial: "hidden" as const, animate: "visible" as const }
    : {};

  const content =
    per === "line" ? (
      <motion.span
        className="block"
        style={{ willChange: "transform, opacity, filter" }}
        variants={perItemVariants}
        {...animProps}
      >
        {segment}
      </motion.span>
    ) : per === "word" ? (
      <motion.span
        aria-hidden="true"
        className="inline-block whitespace-pre"
        style={{ willChange: "transform, opacity, filter" }}
        variants={perItemVariants}
        {...animProps}
      >
        {segment}
      </motion.span>
    ) : (
      <motion.span className="inline-block whitespace-pre">
        {segment.split("").map((char, i) => (
          <motion.span
            aria-hidden="true"
            className="inline-block whitespace-pre"
            key={i}
            style={{ willChange: "transform, opacity, filter" }}
            variants={perItemVariants}
            {...animProps}
          >
            {char}
          </motion.span>
        ))}
      </motion.span>
    );

  if (!wrapperClassName) return content;
  return (
    <span
      className={cn(
        per === "line" ? "block" : "inline-block",
        wrapperClassName,
      )}
    >
      {content}
    </span>
  );
}

export function TextReveal({
  children,
  per = "word",
  as = "p",
  variants,
  className,
  preset = "fade",
  delay = 0,
  speedReveal = 1,
  speedSegment = 1,
  trigger = true,
  immediate = false,
  onAnimationComplete,
  onAnimationStart,
  segmentWrapperClassName,
  containerTransition,
  segmentTransition,
  style,
}: TextRevealProps) {
  const segments = useMemo(() => splitText(children, per), [children, per]);
  const MotionTag = motion[as as keyof typeof motion] as typeof motion.div;

  const animatedCount = useMemo(
    () =>
      segments.reduce(
        (acc, seg) => (per !== "line" && /^\s+$/.test(seg) ? acc : acc + 1),
        0,
      ),
    [per, segments],
  );

  // Track previously rendered animated word/line count so live streaming speech
  // only animates newly arriving words without re-running earlier words.
  const prevAnimatedCountRef = useRef(0);
  const baseOffset =
    children.length === 0 ? 0 : Math.min(prevAnimatedCountRef.current, animatedCount);

  useEffect(() => {
    prevAnimatedCountRef.current = animatedCount;
  }, [animatedCount, children]);

  const base = preset
    ? presetVariants[preset]
    : { container: defaultContainerVariants, item: defaultItemVariants };

  const safeRevealSpeed = Math.max(0.1, speedReveal);
  const safeSegmentSpeed = Math.max(0.1, speedSegment);
  const stagger = defaultStaggerTimes[per] / safeRevealSpeed;
  const baseDuration = 0.3 / safeSegmentSpeed;

  const containerVars: Variants = {
    ...base.container,
    visible: {
      ...base.container.visible,
      transition: {
        delayChildren: delay,
        ...containerTransition,
      },
    },
  };

  const computedVariants = variants
    ? {
        container: { ...containerVars, ...variants.container },
        item: { ...base.item, ...variants.item },
      }
    : { container: containerVars, item: base.item };

  let animatedIndex = -1;

  return (
    <AnimatePresence mode="popLayout">
      {trigger && (
        <MotionTag
          animate="visible"
          className={className}
          exit="exit"
          initial={immediate ? false : "hidden"}
          onAnimationComplete={onAnimationComplete}
          onAnimationStart={onAnimationStart}
          style={style}
          variants={computedVariants.container}
        >
          {per !== "line" ? <span className="sr-only">{children}</span> : null}
          {segments.map((segment, index) => {
            const isWhitespace = per !== "line" && /^\s+$/.test(segment);
            if (!isWhitespace) {
              animatedIndex += 1;
            }
            const relativeOrder = Math.max(0, animatedIndex - baseOffset);
            const itemDelay = immediate ? 0 : delay + relativeOrder * stagger;
            const forceSelfAnimate =
              !immediate && baseOffset > 0 && animatedIndex >= baseOffset;

            return (
              <SegmentItem
                key={`${per}-${index}-${segment}`}
                per={per}
                segment={segment}
                variants={computedVariants.item}
                wrapperClassName={segmentWrapperClassName}
                itemDelay={itemDelay}
                itemDuration={baseDuration}
                segmentTransition={segmentTransition}
                forceSelfAnimate={forceSelfAnimate}
              />
            );
          })}
        </MotionTag>
      )}
    </AnimatePresence>
  );
}

export default TextReveal;
